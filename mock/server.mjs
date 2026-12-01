// Independent Feishu Mock service. Separate HTTP process, SQLite message store,
// Standalone mock service. Exam contract: port 9000.
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const port = Number(process.env.MOCK_PORT ?? 9000);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid MOCK_PORT');
const dbPath = resolve(process.env.MOCK_DB_PATH ?? './mock/data/mock.sqlite');
mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
const db = new DatabaseSync(dbPath);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, mode TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS settings(name TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT OR IGNORE INTO settings(name,value) VALUES('mode','ok');`);
let mode = db.prepare("SELECT value FROM settings WHERE name='mode'").get().value;

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 50000) throw Object.assign(new Error('BODY_TOO_LARGE'), { status: 413, code: 'BODY_TOO_LARGE' });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('INVALID_JSON'), { status: 400, code: 'INVALID_JSON' }); }
}

const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (path === '/api/health' && req.method === 'GET') { send(res, 200, { status: 'ok', system: 'feishu-mock', mode }); return; }
    if (path === '/webhook' && req.method === 'POST') {
      const body = await readBody(req);
      if (body?.msg_type !== 'text' || typeof body?.content?.text !== 'string' || !body.content.text) {
        throw Object.assign(new Error('INVALID_PAYLOAD'), { status: 400, code: 'INVALID_PAYLOAD' });
      }
      if (mode === 'fail') { send(res, 500, { code: 1, msg: 'mock failure' }); return; }
      const id = randomUUID();
      db.prepare('INSERT INTO messages(id,mode,payload) VALUES(?,?,?)').run(id, mode, JSON.stringify(body));
      if (mode === 'timeout') {
        // Message IS saved, but the response is deliberately delayed to simulate "delivered, result unknown".
        setTimeout(() => { try { send(res, 200, { code: 0, msg: 'success' }); } catch { /* client already gone */ } }, 30000);
        console.log(JSON.stringify({ at: new Date().toISOString(), event: 'mock_timeout_saved', id }));
        return;
      }
      send(res, 200, { code: 0, msg: 'success' });
      console.log(JSON.stringify({ at: new Date().toISOString(), event: 'mock_message_saved', id }));
      return;
    }
    if (path === '/messages' && req.method === 'GET') {
      const messages = db.prepare('SELECT id,payload,created_at FROM messages ORDER BY created_at,id').all()
        .map(row => ({ id: row.id, received_at: row.created_at, ...JSON.parse(row.payload) }));
      send(res, 200, { count: messages.length, messages });
      return;
    }
    if (path === '/mode' && req.method === 'POST') {
      const body = await readBody(req);
      if (!['ok', 'fail', 'timeout'].includes(body?.mode)) throw Object.assign(new Error('INVALID_MODE'), { status: 400, code: 'INVALID_MODE' });
      mode = body.mode;
      db.prepare("UPDATE settings SET value=? WHERE name='mode'").run(mode);
      send(res, 200, { mode });
      return;
    }
    send(res, 404, { error: { code: 'NOT_FOUND' } });
  } catch (error) {
    send(res, error.status ?? 500, { error: { code: error.code ?? 'MOCK_INTERNAL_ERROR' } });
  }
});
server.listen(port, '0.0.0.0', () => console.log(JSON.stringify({ at: new Date().toISOString(), event: 'mock_listening', port, mode })));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => { db.close(); process.exit(0); }));
