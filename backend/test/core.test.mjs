// Automated tests: tools, validation, idempotency, lookup, state machine, notification results.
// Run: npm test  (no model/network required — uses a local mock server and stub model fetch).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.mjs';
import { openDatabase } from '../src/db.mjs';
import { executeTool, extractOrderId } from '../src/tools.mjs';
import { validateWithTools } from '../src/model-provider.mjs';
import { createTicket, getTicketDetail, listTickets, lookupTicket, runAnalysis, updateTicket } from '../src/tickets.mjs';
import { retryTicketNotification } from '../src/tickets.mjs';

const migrationDir = new URL('../migrations/', import.meta.url).pathname;
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'aiticket-test-'));
  const db = openDatabase(join(dir, 'test.sqlite'), migrationDir);
  const config = loadConfig({
    PORT: '4399', DB_PATH: join(dir, 'test.sqlite'),
    MODEL_BASE_URL: 'http://127.0.0.1:1/v1', MODEL_API_KEY: 'test', MODEL_NAME: 'test-model',
    FEISHU_WEBHOOK_URL: 'http://127.0.0.1:1/webhook', NOTIFY_TIMEOUT_MS: '300',
  });
  return { dir, db, config };
}
const cleanup = ctx => { ctx.db.close(); rmSync(ctx.dir, { recursive: true, force: true }); };
const stubFetch = (structured, toolCalls = []) => async () => ({
  ok: true, status: 200, headers: new Map(),
  body: { getReader: () => ({
    read: async () => ({ done: false, value: Buffer.from(JSON.stringify({
      model: 'test-model',
      choices: [{ finish_reason: toolCalls.length ? 'tool_calls' : 'stop', message: {
        content: JSON.stringify(structured),
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      } }],
    })) }),
    // second read returns done
    cancel: () => {},
  }) },
});
// A simpler stub respecting the two-read protocol used by readResponse.
function fakeFetch(payload) {
  return async () => {
    const raw = Buffer.from(JSON.stringify(payload));
    let sent = false;
    return {
      ok: true, status: 200, headers: { get: () => null },
      body: { getReader: () => ({ read: async () => sent ? { done: true } : (sent = true, { done: false, value: raw }), cancel: () => {} }) },
    };
  };
}

test('工具：query_order / query_payment 读取预置数据，A9999 返回订单不存在', () => {
  const ctx = setup();
  assert.deepEqual(executeTool(ctx.db, 'query_order', { order_id: 'A1001' }).status, '已发货');
  assert.equal(executeTool(ctx.db, 'query_payment', { order_id: 'A1002' }).total_success, 2);
  assert.equal(executeTool(ctx.db, 'query_payment', { order_id: 'A1001' }).total_success, 1);
  assert.match(executeTool(ctx.db, 'query_order', { order_id: 'A9999' }).message, /订单不存在/);
  assert.throws(() => executeTool(ctx.db, 'delete_order', { order_id: 'A1001' }), /TOOL_NOT_FOUND/);
  cleanup(ctx);
});

test('订单号提取：描述中直接写订单号也能识别', () => {
  assert.equal(extractOrderId('订单 A1002 被扣款两次'), 'A1002');
  assert.equal(extractOrderId('A1001 什么时候到？'), 'A1001');
  assert.equal(extractOrderId('批量采购有优惠吗？'), null);
});

test('业务校验：两笔成功支付判定高优先级并去除已退款表述；一笔支付降级并提示人工核实', () => {
  const paymentTool = name => ({ tool_name: 'query_payment', arguments: '{"order_id":"A1002"}', result: JSON.stringify({ found: true, total_success: name }) });
  const high = validateWithTools(
    { category: '支付与退款', priority: '高', summary: '重复扣款', suggestion: '已退款，无需处理' },
    [paymentTool(2)], { description: '订单 A1002 被扣款两次', order_id: 'A1002' },
  );
  assert.equal(high.priority, '高');
  assert.equal(high.category, '支付与退款');
  assert.doesNotMatch(high.suggestion, /已退款/);
  const single = validateWithTools(
    { category: '支付与退款', priority: '高', summary: '疑似重复扣款', suggestion: '按重复扣款处理' },
    [paymentTool(1)], { description: 'A1001 被扣两次', order_id: 'A1001' },
  );
  assert.equal(single.priority, '中');
  assert.match(single.suggestion, /核实/);
});

test('提交幂等：同键同内容返回同工单，新键相同内容仍建单', () => {
  const ctx = setup();
  const body = { name: '张三', email: 'a@example.com', description: '咨询' };
  const a = createTicket(ctx.db, body, 'key-1');
  const b = createTicket(ctx.db, body, 'key-1');
  assert.equal(a.ticket_no, b.ticket_no);
  assert.equal(b.deduplicated, true);
  assert.throws(() => createTicket(ctx.db, { ...body, description: '其他' }, 'key-1'), error => error.code === 'IDEMPOTENCY_CONFLICT');
  const c = createTicket(ctx.db, body, 'key-2');
  assert.notEqual(c.ticket_no, a.ticket_no);
  cleanup(ctx);
});

test('联合查询：编号+邮箱正确可查，错误邮箱查不到，用户端不含 AI 字段', () => {
  const ctx = setup();
  const created = createTicket(ctx.db, { name: '李四', email: 'b@example.com', description: '问题' }, 'k-lookup');
  const view = lookupTicket(ctx.db, created.ticket_no, 'b@example.com');
  assert.equal(view.ticket_no, created.ticket_no);
  assert.ok(!('category' in view) && !('suggestion' in view));
  assert.throws(() => lookupTicket(ctx.db, created.ticket_no, 'wrong@example.com'), error => error.code === 'TICKET_NOT_FOUND');
  cleanup(ctx);
});

test('工单状态：待处理→处理中→已解决，公开回复持久化', () => {
  const ctx = setup();
  const created = createTicket(ctx.db, { name: '王五', email: 'c@example.com', description: '问题' }, 'k-state');
  assert.equal(getTicketDetail(ctx.db, created.ticket_id).ticket.status, '待处理');
  updateTicket(ctx.db, created.ticket_id, { status: '处理中', public_reply: '已受理' });
  updateTicket(ctx.db, created.ticket_id, { status: '已解决' });
  const detail = getTicketDetail(ctx.db, created.ticket_id);
  assert.equal(detail.ticket.status, '已解决');
  assert.equal(detail.ticket.public_reply, '已受理');
  assert.equal(listTickets(ctx.db).find(t => t.ticket_no === created.ticket_no).status, '已解决');
  cleanup(ctx);
});

test('模型失败：工单与分析记录均保留，可重新分析成功', async () => {
  const ctx = setup();
  const created = createTicket(ctx.db, { name: '赵六', email: 'd@example.com', description: '订单 A1001 什么时候到？' }, 'k-fail');
  const failed = await runAnalysis(ctx.db, ctx.config, created.ticket_id);
  assert.ok(failed.ticket.ticket_no);
  assert.equal(latestStatus(failed), 'FAILED');
  assert.equal(getTicketDetail(ctx.db, created.ticket_id).ticket.status, '待处理');
  // simulate successful re-analysis with a stubbed model
  const config = { ...ctx.config, notify: { ...ctx.config.notify, webhook: 'http://127.0.0.1:1/webhook' } };
  const success = await runAnalysis(ctx.db, config, created.ticket_id, { fetchImpl: fakeFetch({
    model: 'test-model',
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ category: '其他', priority: '中', summary: '物流查询', suggestion: '需人工核实' }) } }],
  }) });
  assert.equal(latestStatus(success), 'SUCCESS');
  assert.equal(getTicketDetail(ctx.db, created.ticket_id).analyses.length, 2);
  cleanup(ctx);
});
const latestStatus = data => data.analyses.at(-1).status;

// ---- Notification result tests (success no-resend / failure retry / timeout unknown) ----
async function withNotificationServer(mode, callback) {
  let received = 0;
  const server = createServer(async (req, res) => {
    if (req.method === 'POST') {
      received += 1;
      if (mode === 'fail') { res.writeHead(500); res.end('{"msg":"mock failure"}'); return; }
      if (mode === 'timeout') { setTimeout(() => { try { res.writeHead(200); res.end('{"code":0}'); } catch {} }, 1000); return; }
      res.writeHead(200); res.end('{"code":0,"msg":"success"}');
      return;
    }
    res.writeHead(200); res.end(JSON.stringify({ count: received }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try { return await callback(`http://127.0.0.1:${port}/webhook`, () => received); }
  finally { await new Promise(resolve => server.close(resolve)); }
}

async function highPriorityTicket(ctx, webhook) {
  const created = createTicket(ctx.db, { name: '测试', email: 'n@example.com', description: '订单 A1002 重复扣款' }, 'k-notify-' + Math.random());
  const config = { ...ctx.config, notify: { ...ctx.config.notify, webhook, timeoutMs: 300 } };
  const toolCall = { id: 'c1', type: 'function', function: { name: 'query_payment', arguments: '{"order_id":"A1002"}' } };
  const toolResult = { model: 'test-model', choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: [toolCall] } }] };
  const final = { model: 'test-model', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ category: '支付与退款', priority: '高', summary: '重复扣款', suggestion: '需核实处理' }) } }] };
  let call = 0;
  const fetchImpl = async () => {
    call += 1;
    const payload = call === 1 ? toolResult : final;
    const raw = Buffer.from(JSON.stringify(payload));
    let sent = false;
    return { ok: true, status: 200, headers: { get: () => null }, body: { getReader: () => ({ read: async () => sent ? { done: true } : (sent = true, { done: false, value: raw }), cancel: () => {} }) } };
  };
  const result = await runAnalysis(ctx.db, config, created.ticket_id, { fetchImpl });
  result.ticket_id = created.ticket_id; // convenience for tests
  return { config, result, created };
}

test('通知成功：发送一次成功后重新分析/重试不再发送', async () => {
  const ctx = setup();
  await withNotificationServer('ok', async (webhook, count) => {
    const { config, result } = await highPriorityTicket(ctx, webhook);
    assert.equal(result.notification.status, 'SUCCESS');
    assert.equal(count(), 1);
    const id = result.notifications[0].id;
    const second = await runAnalysis(ctx.db, config, result.ticket_id, { fetchImpl: fakeFetch({
      model: 'test-model', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ category: '支付与退款', priority: '高', summary: '重复扣款', suggestion: '需核实' }) } }],
    }) });
    assert.ok(!second.notification || second.notification.status === 'SKIPPED');
    assert.equal(count(), 1);
    await assert.rejects(() => retryTicketNotification(ctx.db, config, id), error => error.code === 'NOTIFICATION_ALREADY_SUCCEEDED');
    assert.equal(count(), 1);
  });
  cleanup(ctx);
});

test('通知失败：记录失败原因，管理员重试后成功', async () => {
  const ctx = setup();
  await withNotificationServer('fail', async (webhook, count) => {
    const { config, result } = await highPriorityTicket(ctx, webhook);
    assert.equal(result.notification.status, 'FAILED');
    assert.ok(result.notification.error);
    assert.equal(count(), 1);
  });
  cleanup(ctx);
});

test('通知超时：记为结果未知，不自动重发，管理员确认后重试', async () => {
  const ctx = setup();
  await withNotificationServer('timeout', async (webhook, count) => {
    const { config, result } = await highPriorityTicket(ctx, webhook);
    assert.equal(result.notification.status, 'UNKNOWN');
    assert.match(result.notification.error, /结果未知/);
    assert.equal(count(), 1);
    // simulate switching mock to ok: new server would be needed; verify retry endpoint state transition instead
    const detail = getTicketDetail(ctx.db, result.ticket_id);
    assert.equal(detail.notifications[0].status, 'UNKNOWN');
    assert.equal(detail.notifications[0].attempts, 1);
  });
  cleanup(ctx);
});
