// Typed fetch client: ApiError, idempotency key, structured error mapping.
export interface TicketView {
  ticket_no: string; name: string; email: string; description: string;
  status: string; public_reply: string | null; created_at: string; updated_at: string; analysis_status: string;
}
export interface ToolCall { id: string; tool_name: string; arguments: string; result: string; created_at: string }
export interface Analysis {
  id: string; attempt: number; status: string; category: string | null; priority: string | null;
  summary: string | null; suggestion: string | null; error_code: string | null; error_message: string | null;
  validated_output: string | null; duration_ms: number | null; tool_calls: ToolCall[];
}
export interface Notification {
  id: string; status: string; attempts: number; last_error: string | null;
  request_payload: string; response_payload: string | null; created_at: string; updated_at: string;
}
export interface TicketDetail { ticket: Record<string, unknown> & { id: string; ticket_no: string; public_reply: string | null }; analyses: Analysis[]; notifications: Notification[] }
export interface AdminTicket {
  id: string; ticket_no: string; name: string; email: string; description: string; order_id: string | null;
  status: string; department: string | null; assignee: string | null; public_reply: string | null;
  created_at: string; analysis_status: string | null; category: string | null; priority: string | null;
  summary: string | null; suggestion: string | null; error_code: string | null; notification_status: string | null;
}
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); this.name = 'ApiError'; }
}
const base = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
export async function request<T>(path: string, options: { method?: string; body?: unknown; idempotencyKey?: string; signal?: AbortSignal } = {}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 135000);
  options.signal?.addEventListener('abort', () => controller.abort(), { once: true });
  try {
    const response = await fetch(`${base}${path}`, {
      method: options.method || 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(options.method && options.method !== 'GET' ? { 'Idempotency-Key': options.idempotencyKey || crypto.randomUUID() } : {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
    const payload = await response.json().catch(() => null) as { data?: T; error?: { code?: string; message?: string } } | null;
    if (!response.ok) throw new ApiError(response.status, payload?.error?.code || 'HTTP_ERROR', payload?.error?.message || `请求失败（${response.status}）`);
    if (!payload || !('data' in payload)) throw new ApiError(502, 'INVALID_RESPONSE', '服务未返回约定数据');
    return payload.data as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (controller.signal.aborted) throw new ApiError(0, 'REQUEST_ABORTED', '请求超时，请重试');
    throw new ApiError(0, 'NETWORK_ERROR', '无法连接服务，请检查网络与后端状态');
  } finally { clearTimeout(timer); }
}
export const get = <T>(path: string) => request<T>(path);
export const post = <T>(path: string, body: unknown, key?: string) => request<T>(path, { method: 'POST', body, idempotencyKey: key });
export const patch = <T>(path: string, body: unknown) => request<T>(path, { method: 'PATCH', body });
