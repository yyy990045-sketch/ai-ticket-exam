// Ticket service: submission, idempotency, joint lookup, status, AI orchestration and admin actions.
import { createHash, randomUUID } from 'node:crypto';
import { all, one, transaction } from './db.mjs';
import { badRequest, conflict, notFound } from './errors.mjs';
import { extractOrderId } from './tools.mjs';
import { analyzeTicket } from './model-provider.mjs';
import { dispatchNotification, listNotifications, retryNotification } from './notify.mjs';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const STATUSES = ['待处理', '处理中', '已解决'];
const text = (value, max, name, allowEmpty = false) => {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim()) || value.length > max) throw badRequest('INVALID_FIELD', `${name}不合法`);
  return value.trim();
};
const canonical = value => JSON.stringify(value, Object.keys(value).sort());
const digest = value => 'sha256:' + createHash('sha256').update(value).digest('hex');

function ticketNo(db) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const n = `TK-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${String(Math.floor(Math.random() * 1000000)).padStart(6, '0')}`;
    if (!one(db, 'SELECT id FROM tickets WHERE ticket_no=?', n)) return n;
  }
  throw conflict('TICKET_NUMBER_EXHAUSTED', '工单编号生成失败，请重试');
}

export function createTicket(db, body, idempotencyKey) {
  if (!idempotencyKey) throw badRequest('IDEMPOTENCY_KEY_REQUIRED', '缺少请求幂等键');
  const name = text(body?.name, 100, '姓名');
  const email = text(body?.email, 200, '邮箱');
  if (!EMAIL.test(email)) throw badRequest('INVALID_EMAIL', '邮箱格式不正确');
  const description = text(body?.description, 4000, '问题描述');
  const explicitOrder = body?.order_id === undefined || body?.order_id === '' ? null : text(body.order_id, 64, '订单号');
  const orderId = explicitOrder || extractOrderId(description);
  const requestHash = digest(canonical({ name, email, description, order_id: explicitOrder }));
  const existing = one(db, 'SELECT * FROM idempotency WHERE key=?', idempotencyKey);
  if (existing) {
    if (existing.request_hash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', '幂等键已用于其他请求');
    return { ...JSON.parse(existing.response_payload), deduplicated: true };
  }
  const id = randomUUID();
  const no = ticketNo(db);
  const response = transaction(db, () => {
    db.prepare(`INSERT INTO tickets(id,ticket_no,name,email,description,order_id) VALUES(?,?,?,?,?,?)`)
      .run(id, no, name, email, description, orderId);
    db.prepare('INSERT INTO idempotency(key,request_hash,response_payload) VALUES(?,?,?)')
      .run(idempotencyKey, requestHash, JSON.stringify({ ticket_id: id, ticket_no: no }));
    return { ticket_id: id, ticket_no: no, deduplicated: false };
  });
  return response;
}

export function lookupTicket(db, ticketNo, email) {
  const no = text(ticketNo, 64, '工单编号');
  const mail = text(email, 200, '邮箱');
  const row = one(db, 'SELECT * FROM tickets WHERE ticket_no=? AND email=?', no, mail);
  if (!row) throw notFound('TICKET_NOT_FOUND', '工单编号与邮箱不匹配');
  const latest = one(db, 'SELECT * FROM analyses WHERE ticket_id=? ORDER BY attempt DESC LIMIT 1', row.id);
  return {
    ticket_no: row.ticket_no,
    name: row.name,
    email: row.email,
    description: row.description,
    status: row.status,
    public_reply: row.public_reply,
    created_at: row.created_at,
    updated_at: row.updated_at,
    analysis_status: latest?.status ?? 'PENDING',
  };
}

function latestAnalysis(db, ticketId) {
  return one(db, 'SELECT * FROM analyses WHERE ticket_id=? ORDER BY attempt DESC LIMIT 1', ticketId);
}

export function listTickets(db) {
  return all(db, `SELECT t.id,t.ticket_no,t.name,t.email,t.description,t.order_id,t.status,t.department,t.assignee,t.public_reply,t.created_at,t.updated_at,
    a.status AS analysis_status,a.category,a.priority,a.summary,a.suggestion,a.error_code,a.error_message,
    (SELECT status FROM notifications n WHERE n.ticket_id=t.id ORDER BY n.created_at DESC LIMIT 1) AS notification_status
    FROM tickets t LEFT JOIN analyses a ON a.id=(SELECT id FROM analyses WHERE ticket_id=t.id ORDER BY attempt DESC LIMIT 1)
    ORDER BY t.created_at DESC, t.ticket_no DESC`);
}

export function getTicketDetail(db, id) {
  const ticket = one(db, 'SELECT * FROM tickets WHERE id=?', id);
  if (!ticket) throw notFound('TICKET_NOT_FOUND', '工单不存在');
  const analyses = all(db, 'SELECT * FROM analyses WHERE ticket_id=? ORDER BY attempt ASC', id).map(row => ({
    ...row,
    tool_calls: all(db, 'SELECT id,tool_name,arguments,result,created_at FROM tool_calls WHERE analysis_id=? ORDER BY created_at,id', row.id),
  }));
  return { ticket, analyses, notifications: listNotifications(db, id) };
}

export function updateTicket(db, id, body) {
  const ticket = one(db, 'SELECT * FROM tickets WHERE id=?', id);
  if (!ticket) throw notFound('TICKET_NOT_FOUND', '工单不存在');
  const allowed = ['status', 'assignee', 'public_reply'];
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !allowed.includes(k)) || !Object.keys(body).length) {
    throw badRequest('UNKNOWN_FIELD', '仅可修改状态、负责人或公开回复');
  }
  const updates = [];
  const values = [];
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status)) throw badRequest('INVALID_STATUS', '状态只能是待处理、处理中或已解决');
    updates.push('status=?'); values.push(body.status);
  }
  if (body.assignee !== undefined) { updates.push('assignee=?'); values.push(text(body.assignee, 100, '负责人')); }
  if (body.public_reply !== undefined) { updates.push('public_reply=?'); values.push(text(body.public_reply, 4000, '公开回复', true)); }
  updates.push('updated_at=CURRENT_TIMESTAMP'); values.push(id);
  db.prepare(`UPDATE tickets SET ${updates.join(',')} WHERE id=?`).run(...values);
  return getTicketDetail(db, id);
}

// Save-then-analyze: the ticket is already committed before any model or tool call.
// Model errors leave the ticket and a FAILED analysis record in place; any ticket can be re-analyzed.
export async function runAnalysis(db, config, id, { fetchImpl = fetch } = {}) {
  const ticket = one(db, 'SELECT * FROM tickets WHERE id=?', id);
  if (!ticket) throw notFound('TICKET_NOT_FOUND', '工单不存在');
  const attempt = (one(db, 'SELECT MAX(attempt) AS n FROM analyses WHERE ticket_id=?', id)?.n ?? 0) + 1;
  const analysisId = randomUUID();
  const requestId = randomUUID();
  const started = Date.now();
  transaction(db, () => {
    db.prepare(`INSERT INTO analyses(id,ticket_id,attempt,status,model,request_id) VALUES(?,?,?,'PENDING',?,?)`)
      .run(analysisId, id, attempt, config.model.name, requestId);
  });
  try {
    const output = await analyzeTicket(config, db, {
      ticket_no: ticket.ticket_no, name: ticket.name, description: ticket.description, order_id: ticket.order_id,
    }, { requestId, fetchImpl });
    const assignment = config.assignees[output.structured.category] ?? config.assignees['其他'];
    transaction(db, () => {
      db.prepare(`UPDATE analyses SET status='SUCCESS',category=?,priority=?,summary=?,suggestion=?,raw_output=?,validated_output=?,duration_ms=?,actual_model=?,request_hash=?,response_hash=?,usage=? WHERE id=?`)
        .run(output.structured.category, output.structured.priority, output.structured.summary, output.structured.suggestion,
          JSON.stringify(output.structured), JSON.stringify({ checks: output.structured.checks, metadata: output.metadata }),
          output.metadata.duration_ms, output.metadata.actual_model, output.metadata.request_hash, output.metadata.response_hash,
          JSON.stringify(output.metadata.usage), analysisId);
      for (const record of output.toolRecords) {
        db.prepare(`INSERT INTO tool_calls(id,analysis_id,ticket_id,tool_name,arguments,result) VALUES(?,?,?,?,?,?)`)
          .run(record.id, analysisId, id, record.tool_name, record.arguments, record.result);
      }
      db.prepare('UPDATE tickets SET department=?,assignee=?,updated_at=CURRENT_TIMESTAMP WHERE id=?')
        .run(assignment.department, assignment.assignee, id);
    });
    const analysis = one(db, 'SELECT * FROM analyses WHERE id=?', analysisId);
    // Re-read the ticket: assignment (department/assignee) was just written and must appear in the notification.
    const currentTicket = one(db, 'SELECT * FROM tickets WHERE id=?', id);
    const notification = await dispatchNotification(db, config, currentTicket, analysis);
    return { ...getTicketDetail(db, id), notification };
  } catch (error) {
    const code = error.code ?? 'ANALYSIS_FAILED';
    transaction(db, () => {
      db.prepare(`UPDATE analyses SET status='FAILED',error_code=?,error_message=?,duration_ms=? WHERE id=?`)
        .run(code, String(error.message ?? code).slice(0, 500), Date.now() - started, analysisId);
    });
    return { ...getTicketDetail(db, id), analysis_error: code };
  }
}

export async function retryTicketNotification(db, config, notificationId) {
  const result = await retryNotification(db, config, notificationId);
  return result;
}

export const latestAnalysisFor = latestAnalysis;
