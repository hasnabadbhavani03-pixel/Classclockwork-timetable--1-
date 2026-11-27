// Backend tests: API contract, validation, SQLite persistence, security, structured logging.
// Run: node --test tests/api.test.js
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createApp } = require('../server/server.js');
const { createLogger } = require('../server/logger.js');
const { openDb } = require('../server/db.js');
const { preset, audit } = require('../js/core.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-'));
const dbFile = path.join(tmp, 'test.db');
const logLines = [];
let app, base;
const logger = createLogger({ level: 'debug', write: l => logLines.push(JSON.parse(l)) });
const j = (p, o) => fetch(base + p, o).then(async r => ({ status: r.status, headers: r.headers, body: await r.json().catch(() => null) }));
const send = (p, method, body) => j(p, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function start() {
  app = createApp({ dbFile, logger });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
}
const stop = () => new Promise(r => app.server.close(r));
before(start);
after(async () => { await stop(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('health endpoint reports db ok', async () => {
  const r = await j('/api/health');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual([r.body.status, r.body.db], ['ok', true]);
});

test('GET /api/state is 404 before anything is saved', async () => {
  assert.strictEqual((await j('/api/state')).status, 404);
});

test('generate returns a conflict-free timetable for the CS sample', async () => {
  const { body: { S } } = await j('/api/presets/1');
  const r = await send('/api/generate', 'POST', { S, seed: 11 });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.U.length, 0);
  assert.strictEqual(r.body.A.length, 66);
  assert.strictEqual(audit(S, r.body.A).length, 0);
  assert.ok(r.body.ms < 1500);
});

test('state round-trips through SQLite unchanged', async () => {
  const { body: { S } } = await j('/api/presets/2');
  const g = (await send('/api/generate', 'POST', { S, seed: 3 })).body;
  const put = await send('/api/state', 'PUT', { S, A: g.A, U: g.U, meta: { ms: g.ms, nodes: g.nodes } });
  assert.strictEqual(put.status, 200);
  const back = await j('/api/state');
  assert.deepStrictEqual(back.body.S, S);
  assert.deepStrictEqual(back.body.A, g.A);
  assert.strictEqual(back.body.meta.ms, g.ms);
});

test('data survives a server restart (real persistence)', async () => {
  const before = (await j('/api/state')).body;
  await stop(); await start();
  assert.deepStrictEqual((await j('/api/state')).body, before);
});

test('audit endpoint reports a faculty clash', async () => {
  const { S, A } = (await j('/api/state')).body;
  const a = A.find(x => x.len === 1), b = A.find(x => x.fac === a.fac && x.id !== a.id && x.batch !== a.batch && x.len === 1);
  a.day = b.day; a.p = b.p;
  const r = await send('/api/audit', 'POST', { S, A });
  assert.ok(r.body.violations.some(v => v.t === 'fac' && /double-booked/.test(v.msg)));
});

test('invalid data is rejected with 422 and a reason, and nothing is stored', async () => {
  const good = (await j('/api/state')).body;
  const bad = structuredClone(good); bad.S.faculty[0].max = -5; bad.A[0].room = 99999;
  const r = await send('/api/state', 'PUT', bad);
  assert.strictEqual(r.status, 422);
  assert.ok(r.body.details.length >= 2);
  assert.deepStrictEqual((await j('/api/state')).body, good, 'stored state untouched');
});

test('malformed JSON -> 400, oversized body -> 413, wrong method -> 405', async () => {
  assert.strictEqual((await j('/api/generate', { method: 'POST', body: '{nope' })).status, 400);
  const big = await fetch(base + '/api/state', { method: 'PUT', body: 'x'.repeat(1024 * 1024 + 10) }).then(r => r.status).catch(() => 413);
  assert.strictEqual(big, 413);
  assert.strictEqual((await j('/api/health', { method: 'POST' })).status, 405);
});

test('text is trimmed/limited and html is stored inert (never executed server side)', async () => {
  const { S } = (await j('/api/state')).body;
  S.subjects[0].name = '  ' + '<img src=x onerror=alert(1)>'.repeat(10) + '  ';
  assert.strictEqual((await send('/api/state', 'PUT', { S })).status, 200);
  const stored = (await j('/api/state')).body.S.subjects[0].name;
  assert.ok(stored.length <= 80 && stored === stored.trim());
});

test('only public front-end files are served; traversal is blocked', async () => {
  const get = p => fetch(base + p).then(r => r.status);
  assert.strictEqual(await get('/'), 200);
  assert.strictEqual(await get('/js/core.js'), 200);
  for (const p of ['/server/db.js', '/package.json', '/data/test.db', '/tests/api.test.js', '/..%2f..%2fetc%2fpasswd', '/js/../server/db.js'])
    assert.strictEqual(await get(p), 404, p);
  const r = await fetch(base + '/');
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
});

test('structured logs: JSON, request ids, solver metrics, failures reported', async () => {
  const S = preset(2); S.rooms = S.rooms.filter(r => !r.lab);
  await send('/api/generate', 'POST', { S, seed: 1 });
  const warn = logLines.find(l => l.level === 'warn' && l.msg === 'solver could not place every class');
  assert.ok(warn, 'solver failure logged at warn');
  assert.ok(warn.unallocated > 0 && Array.isArray(warn.reasons) && warn.reasons.length);
  const req = logLines.filter(l => l.msg === 'request');
  assert.ok(req.length > 5 && req.every(l => l.reqId && l.method && l.path && typeof l.status === 'number' && typeof l.ms === 'number'));
  assert.ok(logLines.some(l => l.msg === 'timetable generated' && l.clashes === 0 && l.nodes > 0));
});

test('DELETE /api/state clears the database', async () => {
  assert.strictEqual((await j('/api/state', { method: 'DELETE' })).status, 200);
  assert.strictEqual((await j('/api/state')).status, 404);
});

test('db layer: foreign keys are enforced', async () => {
  const db = openDb(':memory:');
  const { S } = { S: preset(2) };
  assert.throws(() => db.saveState({ S, A: [{ id: 1, batch: 999, subj: S.subjects[0].id, kind: 'lec', len: 1, day: 0, p: 0, fac: S.faculty[0].id, room: S.rooms[0].id }], U: [], meta: {} }));
  assert.strictEqual(db.loadState(), null, 'failed save rolled back completely');
  db.close();
});
