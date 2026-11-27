'use strict';
/* Input validation + sanitisation for everything that crosses the API boundary.
   validateState() never trusts the caller: it returns a freshly built, normalised copy
   (or a list of human-readable errors). Nothing from the request body is stored as-is. */
const MAX = { rows: 500, allocations: 5000, text: 80, why: 200 };
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const text = v => (typeof v === 'string' ? v.trim().slice(0, MAX.text) : '');

function validateState(body) {
  const errors = [];
  const err = m => { if (errors.length < 25) errors.push(m); };
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, errors: ['Body must be a JSON object'] };
  const S = body.S;
  if (!S || typeof S !== 'object') return { ok: false, errors: ['Missing "S" (resources object)'] };

  const rows = (name, fn) => {
    const arr = S[name];
    if (!Array.isArray(arr)) { err(`S.${name} must be an array`); return []; }
    if (arr.length > MAX.rows) { err(`S.${name} has more than ${MAX.rows} rows`); return []; }
    const seen = new Set(), res = [];
    arr.forEach((o, i) => {
      if (!o || typeof o !== 'object') return err(`S.${name}[${i}] must be an object`);
      if (!isInt(o.id, 1, 1e9)) return err(`S.${name}[${i}].id must be a positive integer`);
      if (seen.has(o.id)) return err(`S.${name}[${i}].id ${o.id} is duplicated`);
      seen.add(o.id);
      const c = fn(o, `S.${name}[${i}]`);
      if (c) res.push({ id: o.id, ...c });
    });
    return res;
  };
  const num = (o, k, lo, hi, p) => { if (!isInt(o[k], lo, hi)) { err(`${p}.${k} must be an integer ${lo}..${hi}`); return null; } return o[k]; };

  const faculty = rows('faculty', (o, p) => {
    const max = num(o, 'max', 0, 60, p);
    const off = Array.isArray(o.off) && o.off.length <= 30 && o.off.every(x => isInt(x, 0, 29));
    if (!off) err(`${p}.off must be an array of slot numbers 0..29`);
    if (!['', 'M', 'A'].includes(o.pref ?? '')) err(`${p}.pref must be "", "M" or "A"`);
    return max === null || !off ? null : { name: text(o.name) || 'Unnamed', max, pref: o.pref ?? '', off: [...new Set(o.off)].sort((a, b) => a - b) };
  });
  const facIds = new Set(faculty.map(f => f.id));
  const subjects = rows('subjects', (o, p) => {
    const lec = num(o, 'lec', 0, 30, p), lab = num(o, 'lab', 0, 6, p), cr = num(o, 'cr', 0, 30, p);
    if (!Array.isArray(o.fac) || !o.fac.every(f => facIds.has(f))) { err(`${p}.fac must list existing faculty ids`); return null; }
    return [lec, lab, cr].includes(null) ? null : { name: text(o.name) || 'Unnamed', code: text(o.code) || '?', lec, lab, cr, fac: [...new Set(o.fac)] };
  });
  const rooms = rows('rooms', (o, p) => {
    const cap = num(o, 'cap', 0, 5000, p);
    return cap === null ? null : { name: text(o.name) || 'Unnamed', cap, lab: !!o.lab };
  });
  const batches = rows('batches', (o, p) => {
    const size = num(o, 'size', 0, 5000, p);
    return size === null ? null : { name: text(o.name) || 'Unnamed', size };
  });
  const lunch = S.lunch;
  if (!isInt(lunch, 1, 5)) err('S.lunch must be an integer 1..5 (lunch is held after this period)');

  const ids = { subj: new Set(subjects.map(x => x.id)), fac: facIds, room: new Set(rooms.map(x => x.id)), batch: new Set(batches.map(x => x.id)) };
  const A = body.A ?? [], U = body.U ?? [];
  if (!Array.isArray(A) || A.length > MAX.allocations) err(`A must be an array of at most ${MAX.allocations} allocations`);
  if (!Array.isArray(U) || U.length > MAX.allocations) err(`U must be an array of at most ${MAX.allocations} entries`);
  const cleanA = [], cleanU = [], seenA = new Set();
  if (Array.isArray(A) && A.length <= MAX.allocations) A.forEach((a, i) => {
    const ok = a && isInt(a.id, 1, 1e9) && !seenA.has(a.id) && ['lec', 'lab'].includes(a.kind) && isInt(a.len, 1, 6) && isInt(a.day, 0, 4) && isInt(a.p, 0, 5) &&
      ids.subj.has(a.subj) && ids.fac.has(a.fac) && ids.room.has(a.room) && ids.batch.has(a.batch);
    if (!ok) return err(`A[${i}] is malformed or references an unknown subject/faculty/room/batch`);
    seenA.add(a.id); cleanA.push({ id: a.id, batch: a.batch, subj: a.subj, kind: a.kind, len: a.len, day: a.day, p: a.p, fac: a.fac, room: a.room });
  });
  if (Array.isArray(U) && U.length <= MAX.allocations) U.forEach((u, i) => {
    const ok = u && ['lec', 'lab'].includes(u.kind) && isInt(u.len, 1, 6) && ids.subj.has(u.subj) && ids.batch.has(u.batch);
    if (!ok) return err(`U[${i}] is malformed or references an unknown subject/batch`);
    cleanU.push({ batch: u.batch, subj: u.subj, kind: u.kind, len: u.len, why: String(u.why ?? '').slice(0, MAX.why) });
  });
  const m = body.meta && typeof body.meta === 'object' ? body.meta : {};
  const meta = { ms: isInt(m.ms, 0, 1e7) ? m.ms : null, nodes: isInt(m.nodes, 0, 1e12) ? m.nodes : null };

  if (errors.length) return { ok: false, errors };
  return { ok: true, state: { S: { subjects, faculty, rooms, batches, lunch }, A: cleanA, U: cleanU, meta } };
}

module.exports = { validateState, MAX };
