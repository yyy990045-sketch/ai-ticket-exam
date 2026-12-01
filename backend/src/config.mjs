// Centralized, fail-fast configuration guard for model and service settings.
const fail = (name, reason) => {
  throw Object.assign(new Error(`${name}: ${reason}`), { code: 'CONFIG_INVALID' });
};
const int = (value, fallback, min, max, name) => {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) fail(name, `must be integer in [${min},${max}]`);
  return n;
};
const str = (value, name, min = 1) => {
  if (typeof value !== 'string' || value.trim().length < min) fail(name, 'required');
  return value.trim();
};

export function loadConfig(env = process.env) {
  const port = int(env.PORT, 4318, 1024, 65535, 'PORT');
  const dbPath = str(env.DB_PATH ?? './backend/data/ai-ticket.sqlite', 'DB_PATH');
  const baseUrl = str(env.MODEL_BASE_URL ?? '', 'MODEL_BASE_URL').replace(/\/$/, '');
  let endpoint;
  try {
    endpoint = new URL(`${baseUrl}/chat/completions`).href;
  } catch {
    fail('MODEL_BASE_URL', 'not a valid URL');
  }
  const protocol = new URL(endpoint).protocol;
  if (protocol !== 'http:' && protocol !== 'https:') fail('MODEL_BASE_URL', 'only http/https allowed');
  const apiKey = str(env.MODEL_API_KEY ?? '', 'MODEL_API_KEY');
  const model = str(env.MODEL_NAME ?? '', 'MODEL_NAME');
  if (model.length > 120 || /[\u0000-\u001f]/u.test(model)) fail('MODEL_NAME', 'invalid characters');
  const webhook = str(env.FEISHU_WEBHOOK_URL ?? '', 'FEISHU_WEBHOOK_URL');
  if (new URL(webhook).protocol !== 'http:' && new URL(webhook).protocol !== 'https:') fail('FEISHU_WEBHOOK_URL', 'only http/https allowed');
  return {
    port,
    dbPath,
    model: {
      endpoint,
      apiKey,
      name: model,
      timeoutMs: int(env.MODEL_TIMEOUT_MS, 60000, 1000, 180000, 'MODEL_TIMEOUT_MS'),
      maxOutputTokens: int(env.MODEL_OUTPUT_TOKENS, 1800, 128, 8000, 'MODEL_OUTPUT_TOKENS'),
      maxToolRounds: int(env.MODEL_MAX_TOOL_ROUNDS, 3, 1, 6, 'MODEL_MAX_TOOL_ROUNDS'),
    },
    notify: {
      webhook,
      timeoutMs: int(env.NOTIFY_TIMEOUT_MS, 8000, 100, 10000, 'NOTIFY_TIMEOUT_MS'), // hard cap 10s per exam
    },
    assignees: {
      技术问题: { department: str(env.TECH_DEPARTMENT ?? '技术组', 'TECH_DEPARTMENT'), assignee: str(env.TECH_ASSIGNEE ?? '张工', 'TECH_ASSIGNEE') },
      支付与退款: { department: str(env.PAYMENT_DEPARTMENT ?? '售后组', 'PAYMENT_DEPARTMENT'), assignee: str(env.PAYMENT_ASSIGNEE ?? '李敏', 'PAYMENT_ASSIGNEE') },
      其他: { department: str(env.OTHER_DEPARTMENT ?? '客服组', 'OTHER_DEPARTMENT'), assignee: str(env.OTHER_ASSIGNEE ?? '王芳', 'OTHER_ASSIGNEE') },
    },
  };
}
