// Hardening tests: rate limiting, optional API-token auth on writes, metrics endpoint.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createApp } = require('../server/server.js');
const { createLogger } = require('../server/logger.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-h-'));
const quiet = createLogger({ level: 'error', write: () => {} });
const apps = [];
async function boot(opts) {
  const app = createApp({ dbFile: path.join(tmp, `${apps.length}.db`), logger: quiet, ...opts });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r)); apps.push(app);
  return `http://127.0.0.1:${app.server.address().port}`;
}
after(async () => { for (const a of apps) await new Promise(r => a.server.close(r)); fs.rmSync(tmp, { recursive: true, force: true }); });

test('rate limiter returns 429 after the per-IP limit', async () => {
  const base = await boot({ rateMax: 3 });
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await fetch(base + '/api/health')).status);
  assert.deepStrictEqual(codes, [200, 200, 200, 429, 429]);
});

test('writes need the API token when one is configured; reads stay open', async () => {
  const base = await boot({ apiToken: 's3cret' });
  const del = h => fetch(base + '/api/state', { method: 'DELETE', headers: h }).then(r => r.status);
  assert.strictEqual(await del({}), 401);
  assert.strictEqual(await del({ Authorization: 'Bearer wrong!' }), 401);
  assert.strictEqual(await del({ Authorization: 'Bearer s3cret' }), 200);
  assert.strictEqual((await fetch(base + '/api/health')).status, 200);
});

test('metrics endpoint counts solves', async () => {
  const base = await boot({});
  const { S } = await (await fetch(base + '/api/presets/2')).json();
  await fetch(base + '/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ S }) });
  const m = await (await fetch(base + '/api/metrics')).json();
  assert.strictEqual(m.solves, 1);
  assert.ok(m.requests >= 2);
});
