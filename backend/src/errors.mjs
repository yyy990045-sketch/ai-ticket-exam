// Typed error system and normalized JSON error mapping.
export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
export const badRequest = (code, message = '请求格式不正确', details) => new AppError(400, code, message, details);
export const notFound = (code = 'NOT_FOUND', message = '未找到对应记录') => new AppError(404, code, message);
export const conflict = (code, message = '当前状态不允许该操作') => new AppError(409, code, message);
export const unavailable = (code, message = '服务暂时不可用') => new AppError(503, code, message);
export function normalizeError(error, requestId) {
  if (error instanceof AppError) {
    return { status: error.status, body: { error: { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }), request_id: requestId } } };
  }
  return { status: 500, body: { error: { code: 'INTERNAL_ERROR', message: '服务内部错误', request_id: requestId } } };
}
