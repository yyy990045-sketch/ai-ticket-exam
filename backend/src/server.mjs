// Controller layer: HTTP parsing only, no business logic. Local dev server; production uses nginx + Node.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, extname, join } from 'node:path';
import { loadConfig } from './config.mjs';
import { openDatabase } from './db.mjs';
import { AppError, badRequest, normalizeError } from './errors.mjs';
import { createTicket, getTicketDetail, listTickets, lookupTicket, retryTicketNotification, runAnalysis, updateTicket } from './tickets.mjs';

const config = loadConfig();
const db = openDatabase(config.dbPath, new URL('../migrations/', import.meta.url).pathname);
const log = event => console.log(JSON.stringify({ at: new Date().toISOString(), ...event }));

async function readBody(req, max = 100000) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw badRequest('BODY_TOO_LARGE', '请求体过大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw badRequest('INVALID_JSON', '请求体不是合法 JSON'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest('INVALID_BODY', '请求体必须是对象');
  return body;
}

function send(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

const publicDir = resolve(new URL('../../public/', import.meta.url).pathname);
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };
function serveStatic(path, res) {
  const relative = path === '/' ? 'index.html' : path.replace(/^\/+/, '');
  const file = resolve(join(publicDir, relative));
  if (!file.startsWith(publicDir) || !existsSync(file)) {
    const index = join(publicDir, 'index.html');
    if (existsSync(index)) { res.writeHead(200, { 'Content-Type': mime['.html'] }); res.end(readFileSync(index)); return true; }
    return false;
  }
  res.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
  return true;
}

const server = createServer(async (req, res) => {
  const requestId = randomUUID();
  try {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    if (req.method === 'GET' && !path.startsWith('/api/') && serveStatic(path, res)) return;
    if (path === '/api/health' && req.method === 'GET') {
      send(res, 200, { data: { status: 'ok', storage: 'sqlite', model: config.model.name, notify: 'webhook' } });
      return;
    }
    if (path === '/api/tickets' && req.method === 'POST') {
      const body = await readBody(req);
      const key = String(req.headers['idempotency-key'] ?? '');
      if (!key) throw badRequest('IDEMPOTENCY_KEY_REQUIRED', '缺少 Idempotency-Key');
      const created = createTicket(db, body, key);
      const result = created.deduplicated ? created : await runAnalysis(db, config, created.ticket_id);
      log({ event: 'ticket_submitted', ticket_no: created.ticket_no, deduplicated: created.deduplicated });
      send(res, 201, { data: { ticket_no: created.ticket_no, ticket_id: created.ticket_id, ...result } });
      return;
    }
    if (path === '/api/tickets/lookup' && req.method === 'GET') {
      const data = lookupTicket(db, url.searchParams.get('ticket_no'), url.searchParams.get('email'));
      send(res, 200, { data });
      return;
    }
    if (path === '/api/admin/tickets' && req.method === 'GET') {
      send(res, 200, { data: { tickets: listTickets(db) } });
      return;
    }
    const detailMatch = /^\/api\/admin\/tickets\/([^/]+)$/.exec(path);
    if (detailMatch && req.method === 'GET') {
      send(res, 200, { data: getTicketDetail(db, decodeURIComponent(detailMatch[1])) });
      return;
    }
    if (detailMatch && (req.method === 'PATCH' || req.method === 'PUT')) {
      send(res, 200, { data: updateTicket(db, decodeURIComponent(detailMatch[1]), await readBody(req)) });
      return;
    }
    const reanalyze = /^\/api\/admin\/tickets\/([^/]+)\/reanalyze$/.exec(path);
    if (reanalyze && req.method === 'POST') {
      send(res, 200, { data: await runAnalysis(db, config, decodeURIComponent(reanalyze[1])) });
      return;
    }
    const retry = /^\/api\/admin\/notifications\/([^/]+)\/retry$/.exec(path);
    if (retry && req.method === 'POST') {
      send(res, 200, { data: await retryTicketNotification(db, config, decodeURIComponent(retry[1])) });
      return;
    }
    send(res, 404, { error: { code: 'NOT_FOUND', message: '接口不存在', request_id: requestId } });
  } catch (error) {
    const normalized = normalizeError(error, requestId);
    if (normalized.status >= 500) log({ event: 'request_error', request_id: requestId, code: normalized.body.error.code });
    send(res, normalized.status, normalized.body);
  }
});

server.listen(config.port, '0.0.0.0', () => log({ event: 'api_listening', port: config.port }));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => { db.close(); process.exit(0); }));
