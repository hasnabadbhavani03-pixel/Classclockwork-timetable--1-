// Scheduling engine tests (headless: no DOM, no server).   Run: node tests/solver.test.js
const assert = require('assert');
const { preset, solve, audit, gini } = require('../js/core.js');

// 1. Both sample datasets solve completely, conflict-free, in < 1.5 s, for several seeds
for (const n of [1, 2]) {
  const S = preset(n);
  for (let seed = 1; seed <= 5; seed++) {
    const r = solve(S, 1400, seed * 13);
    assert.strictEqual(r.U.length, 0, `preset ${n} seed ${seed}: all classes placed`);
    assert.strictEqual(audit(S, r.A).length, 0, `preset ${n} seed ${seed}: no clashes`);
    assert.ok(r.ms < 1500, `preset ${n}: solved under 1.5 s (took ${r.ms} ms)`);
  }
  console.log(`preset ${n}: OK`);
}

// 2. Lab blocks are atomic and never straddle lunch, for every lunch position
for (const lunch of [2, 3, 4]) {
  const S = preset(1); S.lunch = lunch;
  const r = solve(S, 1400, 7);
  for (const a of r.A) {
    assert.ok(a.p + a.len <= 6, 'block fits in the day');
    assert.ok(!(a.p < lunch && a.p + a.len > lunch), `lunch=${lunch}: ${a.kind} block ${a.p}+${a.len} crosses lunch`);
  }
  assert.strictEqual(audit(S, r.A).length, 0, `lunch=${lunch}: audit clean`);
}
console.log('lab blocks respect lunch: OK');

// 3. Same seed gives the same timetable (reproducible demos)
{
  const S = preset(2), a = solve(S, 1400, 42).A, b = solve(S, 1400, 42).A;
  assert.deepStrictEqual(a.map(x => [x.day, x.p, x.fac, x.room]), b.map(x => [x.day, x.p, x.fac, x.room]));
  console.log('deterministic per seed: OK');
}

// 4. Auditor catches each rule violation
{
  const S = preset(2), A = solve(S, 1400, 5).A;
  const a = A.find(x => x.len === 1), b = A.find(x => x.fac === a.fac && x.id !== a.id && x.batch !== a.batch && x.len === 1);
  a.day = b.day; a.p = b.p;
  assert.ok(audit(S, A).some(v => v.t === 'fac'), 'faculty clash detected');

  const A2 = solve(S, 1400, 5).A, x = A2.find(q => q.kind === 'lec');
  S.rooms.find(r => r.id === x.room).cap = 1;
  assert.ok(audit(S, A2).some(v => v.t === 'cap'), 'room capacity violation detected');

  const S3 = preset(2), A3 = solve(S3, 1400, 5).A, y = A3.find(q => q.kind === 'lec');
  const other = A3.find(q => q.id !== y.id && q.room !== y.room && q.kind === 'lec');
  other.day = y.day; other.p = y.p; other.room = y.room;
  assert.ok(audit(S3, A3).some(v => v.t === 'room'), 'room double-booking detected');
  console.log('auditor: OK');
}

// 5. Impossible configuration degrades gracefully with a reason for every unplaced class
{
  const S = preset(2); S.rooms = S.rooms.filter(r => !r.lab);
  const r = solve(S, 1400, 1);
  assert.ok(r.U.length > 0 && r.A.length > 0, 'unallocated classes reported, no crash');
  assert.ok(r.U.every(u => u.why && u.why.length > 5), 'every unallocated class explains why');
  assert.strictEqual(audit(S, r.A).length, 0, 'partial timetable is still conflict-free');
  console.log('graceful degradation: OK');
}

// 6. Gini coefficient
assert.ok(Math.abs(gini([5, 5, 5])) < 1e-9 && gini([0, 0, 10]) > 0.6 && gini([]) === 0, 'gini');
console.log('all solver tests passed');
