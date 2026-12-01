-- All business data is synthetic. Tables mirror the exam deliverables: tickets, analyses, tool calls, notifications.
CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  ticket_no TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  description TEXT NOT NULL,
  order_id TEXT,
  status TEXT NOT NULL DEFAULT '待处理' CHECK(status IN ('待处理','处理中','已解决')),
  department TEXT,
  assignee TEXT,
  public_reply TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_tickets_lookup ON tickets(ticket_no, email);

CREATE TABLE IF NOT EXISTS analyses (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  attempt INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('PENDING','SUCCESS','FAILED')),
  category TEXT,
  priority TEXT,
  summary TEXT,
  suggestion TEXT,
  raw_output TEXT,
  validated_output TEXT,
  error_code TEXT,
  error_message TEXT,
  model TEXT,
  request_id TEXT,
  duration_ms INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_analyses_ticket ON analyses(ticket_id, attempt);

CREATE TABLE IF NOT EXISTS tool_calls (
  id TEXT PRIMARY KEY,
  analysis_id TEXT NOT NULL REFERENCES analyses(id),
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  tool_name TEXT NOT NULL,
  arguments TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_tool_calls_analysis ON tool_calls(analysis_id);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  analysis_id TEXT NOT NULL REFERENCES analyses(id),
  status TEXT NOT NULL CHECK(status IN ('PENDING','IN_FLIGHT','SUCCESS','FAILED','UNKNOWN')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  request_payload TEXT,
  response_payload TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_notifications_ticket ON notifications(ticket_id);

CREATE TABLE IF NOT EXISTS idempotency (
  key TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  response_payload TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS orders (
  order_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  source_class TEXT NOT NULL DEFAULT 'SYNTHETIC'
);
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'CNY',
  status TEXT NOT NULL,
  source_class TEXT NOT NULL DEFAULT 'SYNTHETIC'
);

-- Preset synthetic fixture data required by the exam. Tools read ONLY from these tables.
INSERT OR IGNORE INTO orders(order_id, status) VALUES('A1001','已发货');
INSERT OR IGNORE INTO orders(order_id, status) VALUES('A1002','待发货');
INSERT OR IGNORE INTO payments(id, order_id, amount, status) VALUES('P-A1001-1','A1001',199,'成功');
INSERT OR IGNORE INTO payments(id, order_id, amount, status) VALUES('P-A1002-1','A1002',299,'成功');
INSERT OR IGNORE INTO payments(id, order_id, amount, status) VALUES('P-A1002-2','A1002',299,'成功');
