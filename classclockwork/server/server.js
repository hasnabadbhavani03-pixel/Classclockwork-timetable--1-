'use strict';
/* ClassClockwork backend: static hosting + JSON API + SQLite persistence + structured logs.
   Zero npm dependencies (node:http, node:sqlite). Run: npm start  ->  http://localhost:3000 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const CC = require('../js/core.js');
const { openDb } = require('./db.js');
const { createLogger } = require('./logger.js');
const { validateState } = require('./validate.js');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC = new Set(['index.html', 'css', 'js']); // only these top-level entries are ever served
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.ico': 'image/x-icon' };
const MAX_BODY = 1024 * 1024;
const SECURITY = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
};

const RATE = { windowMs: 60_000, max: +process.env.RATE_LIMIT || 120 }; // per client IP, API routes only
const safeEqual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

class HttpError extends Error { constructor(status, message, details) { super(message); this.status = status; this.details = details; } }

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > MAX_BODY) { reject(new HttpError(413, 'Request body too large (max 1 MB)')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new HttpError(400, 'Body is not valid JSON')); } });
    req.on('error', reject);
  });
}

function createApp({ dbFile = process.env.DB_FILE || path.join(ROOT, 'data', 'classclockwork.db'), logger = createLogger(), apiToken = process.env.API_TOKEN || '', rateMax = RATE.max } = {}) {
  const db = openDb(dbFile);
  const startedAt = Date.now();
  const hits = new Map(); // ip -> { n, reset }
  const metrics = { requests: 0, errors: 0, solves: 0, solveMsTotal: 0, partialSolves: 0 };
  const WRITE = new Set(['PUT /api/state', 'DELETE /api/state']);
  function rateLimit(ip) {
    const now = Date.now(); let h = hits.get(ip);
    if (!h || now > h.reset) { h = { n: 0, reset: now + RATE.windowMs }; hits.set(ip, h); }
    if (++h.n > rateMax) throw new HttpError(429, 'Too many requests, slow down', { retryAfterSec: Math.ceil((h.reset - now) / 1000) });
    if (hits.size > 10_000) for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
  }
  function authorize(req, key) {
    if (!apiToken || !WRITE.has(key)) return;
    const got = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!got || !safeEqual(got, apiToken)) throw new HttpError(401, 'Missing or invalid API token');
  }

  const routes = {
    'GET /api/health': () => ({ status: 'ok', uptimeSec: Math.round((Date.now() - startedAt) / 1000), db: db.ping() }),

    'GET /api/metrics': () => ({ ...metrics, avgSolveMs: metrics.solves ? Math.round(metrics.solveMsTotal / metrics.solves) : 0, uptimeSec: Math.round((Date.now() - startedAt) / 1000) }),

    'GET /api/state': () => { const st = db.loadState(); if (!st) throw new HttpError(404, 'No saved timetable yet'); return st; },

    'PUT /api/state': async (req, log) => {
      const v = validateState(await readJson(req));
      if (!v.ok) throw new HttpError(422, 'Invalid timetable data', v.errors);
      db.saveState(v.state);
      const { S, A, U } = v.state;
      log.info('state saved', { subjects: S.subjects.length, faculty: S.faculty.length, rooms: S.rooms.length, batches: S.batches.length, allocations: A.length, unallocated: U.length });
      return { saved: true, allocations: A.length, unallocated: U.length };
    },

    'DELETE /api/state': (req, log) => { db.clear(); log.info('state cleared'); return { cleared: true }; },

    'GET /api/presets/:n': (req, log, params) => {
      const n = +params.n; if (![1, 2].includes(n)) throw new HttpError(404, 'Unknown preset (use 1 or 2)');
      CC.setNextId(1); return { S: CC.preset(n) };
    },

    'POST /api/generate': async (req, log) => {
      const body = await readJson(req);
      const v = validateState({ S: body.S });
      if (!v.ok) throw new HttpError(422, 'Invalid resources', v.errors);
      const seed = Number.isInteger(body.seed) ? body.seed : 1;
      const r = CC.solve(v.state.S, 1400, seed);
      const clashes = CC.audit(v.state.S, r.A).length;
      metrics.solves++; metrics.solveMsTotal += r.ms || 0; if (r.U.length) metrics.partialSolves++;
      const ctx = { ms: r.ms, nodes: r.nodes, placed: r.A.length, unallocated: r.U.length, clashes, seed };
      if (r.U.length) log.warn('solver could not place every class', { ...ctx, reasons: [...new Set(r.U.map(u => u.why))] });
      else log.info('timetable generated', ctx);
      return r;
    },

    'POST /api/audit': async (req) => {
      const v = validateState(await readJson(req));
      if (!v.ok) throw new HttpError(422, 'Invalid timetable data', v.errors);
      return { violations: CC.audit(v.state.S, v.state.A) };
    },
  };

  function match(method, pathname) {
    for (const key of Object.keys(routes)) {
      const [m, pattern] = key.split(' '); if (m !== method) continue;
      const pp = pattern.split('/'), rp = pathname.split('/'); if (pp.length !== rp.length) continue;
      const params = {}; let ok = true;
      pp.forEach((seg, i) => { if (seg.startsWith(':')) params[seg.slice(1)] = decodeURIComponent(rp[i]); else if (seg !== rp[i]) ok = false; });
      if (ok) return { handler: routes[key], params, key };
    }
    return null;
  }

  function serveStatic(pathname, res) {
    let rel; try { rel = decodeURIComponent(pathname); } catch { throw new HttpError(400, 'Bad path'); }
    rel = rel === '/' ? 'index.html' : rel.replace(/^\/+/, '');
    const file = path.resolve(ROOT, rel);
    const top = path.relative(ROOT, file).split(path.sep)[0];
    if (!file.startsWith(ROOT + path.sep) || !PUBLIC.has(top)) throw new HttpError(404, 'Not found');
    let st; try { st = fs.statSync(file); } catch { throw new HttpError(404, 'Not found'); }
    if (!st.isFile()) throw new HttpError(404, 'Not found');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SECURITY });
    fs.createReadStream(file).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    const reqId = crypto.randomUUID().slice(0, 8), t0 = process.hrtime.bigint();
    const log = logger.child({ reqId });
    const url = new URL(req.url, 'http://localhost');
    let status = 200;
    const send = (code, obj) => { status = code; const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b), 'Cache-Control': 'no-store', 'X-Request-Id': reqId, ...SECURITY }); res.end(b); };
    res.on('finish', () => log.info('request', { method: req.method, path: url.pathname, status, ms: Number((process.hrtime.bigint() - t0) / 1000000n) }));
    try {
      if (url.pathname.startsWith('/api/')) {
        metrics.requests++;
        rateLimit(req.socket.remoteAddress || 'unknown');
        const m = match(req.method, url.pathname);
        if (!m) throw new HttpError(Object.keys(routes).some(k => k.split(' ')[1] === url.pathname) ? 405 : 404, 'No such API route');
        authorize(req, m.key);
        send(200, await m.handler(req, log, m.params));
      } else if (req.method === 'GET' || req.method === 'HEAD') serveStatic(url.pathname, res);
      else throw new HttpError(405, 'Method not allowed');
    } catch (e) {
      metrics.errors++;
      if (e instanceof HttpError) { if (!res.headersSent) send(e.status, { error: e.message, details: e.details }); log.warn('request rejected', { status: e.status, reason: e.message }); }
      else { log.error('unhandled error', { err: e }); if (!res.headersSent) send(500, { error: 'Internal server error', requestId: reqId }); }
    }
  });
  server.on('close', () => { try { db.close(); } catch { /* already closed */ } });
  return { server, db, logger };
}

if (require.main === module) {
  const port = +process.env.PORT || 3000, host = process.env.HOST || '127.0.0.1';
  const { server, logger } = createApp();
  server.listen(port, host, () => logger.info('server listening', { url: `http://${host}:${port}`, db: process.env.DB_FILE || 'data/classclockwork.db' }));
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { logger.info('shutting down', { signal: sig }); server.close(() => process.exit(0)); });
}

module.exports = { createApp };
