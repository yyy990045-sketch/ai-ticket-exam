// Notification outbox with explicit claim, success dedupe, failure retry and timeout-as-unknown.
// Outbox state semantics: PENDING / IN_FLIGHT / SUCCESS / FAILED / UNKNOWN.
import { randomUUID } from 'node:crypto';
import { all, one, transaction } from './db.mjs';
import { conflict } from './errors.mjs';

const buildText = (ticket, analysis) => [
  `【AI Ticket 高优先级通知】`,
  `工单编号：${ticket.ticket_no}`,
  `问题摘要：${analysis.summary}`,
  `优先级：${analysis.priority}`,
  `部门：${ticket.department}`,
  `负责人：${ticket.assignee}`,
].join('\n');

// Only a high-priority analysis with no prior notification record may create a new send.
// Once a notification SUCCEEDED, re-analysis or manual retry never sends again.
export function ensureNotification(db, ticket, analysis) {
  if (analysis.priority !== '高') return null;
  const existing = one(db, 'SELECT id FROM notifications WHERE ticket_id=? LIMIT 1', ticket.id);
  if (existing) return null;
  const id = randomUUID();
  const payload = { msg_type: 'text', content: { text: buildText(ticket, analysis) } };
  transaction(db, () => {
    db.prepare(`INSERT INTO notifications(id,ticket_id,analysis_id,status,attempts,request_payload)
      VALUES(?,?,?,'PENDING',0,?)`).run(id, ticket.id, analysis.id, JSON.stringify(payload));
  });
  return one(db, 'SELECT * FROM notifications WHERE id=?', id);
}

function claim(db, id) {
  return transaction(db, () => {
    const row = db.prepare(`UPDATE notifications SET status='IN_FLIGHT', attempts=attempts+1, updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND status='PENDING' RETURNING *`).get(id);
    return row ?? null;
  });
}

async function deliver(db, config, id) {
  const job = claim(db, id);
  if (!job) return { status: 'CLAIMED_OR_SENT', id };
  let outcome = 'FAILED';
  let error = null;
  let responsePayload = null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.notify.timeoutMs);
  try {
    const response = await fetch(config.notify.webhook, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: job.request_payload,
    });
    const text = await response.text();
    try { responsePayload = text ? JSON.parse(text) : null; } catch { responsePayload = { raw: text.slice(0, 500) }; }
    if (response.ok && responsePayload?.code === 0) outcome = 'SUCCESS';
    else error = `HTTP ${response.status} / ${responsePayload?.msg ?? responsePayload?.error ?? '未确认'}`;
  } catch (e) {
    outcome = controller.signal.aborted ? 'UNKNOWN' : 'FAILED';
    error = controller.signal.aborted ? '发送超时（结果未知，未自动重发）' : (e.code ?? e.message ?? '网络错误');
  } finally {
    clearTimeout(timer);
  }
  db.prepare(`UPDATE notifications SET status=?, last_error=?, response_payload=?, updated_at=CURRENT_TIMESTAMP
    WHERE id=? AND status='IN_FLIGHT' AND attempts=?`).run(outcome, error, responsePayload ? JSON.stringify(responsePayload) : null, id, job.attempts);
  return { status: outcome, id, error };
}

// Called right after a successful high-priority analysis.
export async function dispatchNotification(db, config, ticket, analysis) {
  const job = ensureNotification(db, ticket, analysis);
  if (!job) return { status: 'SKIPPED', id: null };
  return deliver(db, config, job.id);
}

// Manual confirmation retry. Explicitly forbidden once a notification has succeeded.
export async function retryNotification(db, config, id) {
  const row = one(db, 'SELECT * FROM notifications WHERE id=?', id);
  if (!row) throw conflict('NOTIFICATION_NOT_FOUND', '通知记录不存在');
  if (row.status === 'SUCCESS') throw conflict('NOTIFICATION_ALREADY_SUCCEEDED', '该通知已成功，不可重复发送');
  if (!['FAILED', 'UNKNOWN'].includes(row.status)) throw conflict('NOTIFICATION_NOT_RETRYABLE', '仅失败或结果未知的通知可重试');
  const reset = db.prepare(`UPDATE notifications SET status='PENDING', updated_at=CURRENT_TIMESTAMP
    WHERE id=? AND status IN ('FAILED','UNKNOWN')`).run(id);
  if (!reset.changes) throw conflict('NOTIFICATION_STATE_CHANGED', '通知状态已变化，请刷新后重试');
  return deliver(db, config, id);
}

export const listNotifications = (db, ticketId) => all(db, 'SELECT * FROM notifications WHERE ticket_id=? ORDER BY created_at DESC', ticketId);
