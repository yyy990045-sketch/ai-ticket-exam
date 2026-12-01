// Two read-only business tools. All data comes from the preset synthetic tables in 001_core.sql.
import { all, one } from './db.mjs';

export const toolDefinitions = [
  {
    type: 'function',
    function: {
      name: 'query_order',
      description: '按订单号查询模拟订单状态。仅可查询，不修改任何数据。',
      parameters: {
        type: 'object',
        properties: { order_id: { type: 'string', description: '订单号，例如 A1001' } },
        required: ['order_id'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'query_payment',
      description: '按订单号查询模拟支付记录（金额与笔数）。仅可查询，不发起支付或退款。',
      parameters: {
        type: 'object',
        properties: { order_id: { type: 'string', description: '订单号，例如 A1002' } },
        required: ['order_id'],
        additionalProperties: false,
      },
    },
  },
];

const toolNames = new Set(toolDefinitions.map(item => item.function.name));
const isOrderId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(value);

export function executeTool(db, name, args) {
  if (!toolNames.has(name)) throw Object.assign(new Error('TOOL_NOT_FOUND'), { code: 'TOOL_NOT_FOUND' });
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(k => k !== 'order_id')) {
    throw Object.assign(new Error('TOOL_ARGUMENTS_INVALID'), { code: 'TOOL_ARGUMENTS_INVALID' });
  }
  const orderId = args.order_id;
  if (!isOrderId(orderId)) throw Object.assign(new Error('TOOL_ORDER_ID_INVALID'), { code: 'TOOL_ORDER_ID_INVALID' });
  if (name === 'query_order') {
    const order = one(db, 'SELECT order_id, status FROM orders WHERE order_id=?', orderId);
    return order ? { found: true, order_id: orderId, status: order.status, source: 'SYNTHETIC' }
      : { found: false, order_id: orderId, message: '订单不存在', source: 'SYNTHETIC' };
  }
  const payments = all(db, 'SELECT id, amount, currency, status FROM payments WHERE order_id=? ORDER BY id', orderId)
    .map(row => ({ payment_id: row.id, amount: row.amount, currency: row.currency, status: row.status }));
  const exists = one(db, 'SELECT order_id FROM orders WHERE order_id=?', orderId);
  return exists
    ? { found: true, order_id: orderId, payments, total_success: payments.filter(p => p.status === '成功').length, source: 'SYNTHETIC' }
    : { found: false, order_id: orderId, payments: [], message: '订单不存在', source: 'SYNTHETIC' };
}

// Deterministic extraction of an order id written directly in the description (e.g. "订单 A1002 被扣款两次").
export function extractOrderId(text) {
  if (typeof text !== 'string') return null;
  const match = /\b(A\d{4})\b/i.exec(text);
  return match ? match[1].toUpperCase() : null;
}
