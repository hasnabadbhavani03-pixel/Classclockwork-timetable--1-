'use strict';
/* SQLite persistence (Node's built-in node:sqlite, so no native build step).
   Normalised tables: subjects, faculty, classrooms, batches, subject_faculty, allocations, unallocated, settings.
   The whole state is replaced inside ONE transaction, so a crash can never leave a half-written timetable. */
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings   (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS subjects   (id INTEGER PRIMARY KEY, name TEXT NOT NULL, code TEXT NOT NULL, lecture_hours INTEGER NOT NULL, lab_hours INTEGER NOT NULL, credits INTEGER NOT NULL, position INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS faculty    (id INTEGER PRIMARY KEY, name TEXT NOT NULL, max_hours INTEGER NOT NULL, preference TEXT NOT NULL DEFAULT '', unavailable TEXT NOT NULL DEFAULT '[]', position INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS classrooms (id INTEGER PRIMARY KEY, name TEXT NOT NULL, capacity INTEGER NOT NULL, is_lab INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS batches    (id INTEGER PRIMARY KEY, name TEXT NOT NULL, size INTEGER NOT NULL, position INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS subject_faculty (subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE, faculty_id INTEGER NOT NULL REFERENCES faculty(id) ON DELETE CASCADE, PRIMARY KEY (subject_id, faculty_id));
CREATE TABLE IF NOT EXISTS allocations (
  id INTEGER PRIMARY KEY, batch_id INTEGER NOT NULL REFERENCES batches(id) ON DELETE CASCADE, subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('lec','lab')), length INTEGER NOT NULL CHECK (length BETWEEN 1 AND 6),
  day INTEGER NOT NULL CHECK (day BETWEEN 0 AND 4), period INTEGER NOT NULL CHECK (period BETWEEN 0 AND 5),
  faculty_id INTEGER NOT NULL REFERENCES faculty(id) ON DELETE CASCADE, room_id INTEGER NOT NULL REFERENCES classrooms(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS unallocated (position INTEGER PRIMARY KEY, batch_id INTEGER NOT NULL REFERENCES batches(id) ON DELETE CASCADE, subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE, kind TEXT NOT NULL, length INTEGER NOT NULL, reason TEXT NOT NULL);
`;
const TABLES_CHILD_FIRST = ['allocations', 'unallocated', 'subject_faculty', 'subjects', 'faculty', 'classrooms', 'batches', 'settings'];

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  db.exec(SCHEMA);

  const tx = fn => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };

  function clear() { tx(() => { for (const t of TABLES_CHILD_FIRST) db.exec(`DELETE FROM ${t}`); }); }

  /** Replace the stored state with `st` (already validated: {S, A, U, meta}). */
  function saveState({ S, A, U, meta }) {
    tx(() => {
      for (const t of TABLES_CHILD_FIRST) db.exec(`DELETE FROM ${t}`);
      S.faculty.forEach((f, i) => db.prepare('INSERT INTO faculty VALUES (?,?,?,?,?,?)').run(f.id, f.name, f.max, f.pref, JSON.stringify(f.off), i));
      S.subjects.forEach((s, i) => db.prepare('INSERT INTO subjects VALUES (?,?,?,?,?,?,?)').run(s.id, s.name, s.code, s.lec, s.lab, s.cr, i));
      S.rooms.forEach((r, i) => db.prepare('INSERT INTO classrooms VALUES (?,?,?,?,?)').run(r.id, r.name, r.cap, r.lab ? 1 : 0, i));
      S.batches.forEach((b, i) => db.prepare('INSERT INTO batches VALUES (?,?,?,?)').run(b.id, b.name, b.size, i));
      for (const s of S.subjects) for (const f of s.fac) db.prepare('INSERT INTO subject_faculty VALUES (?,?)').run(s.id, f);
      for (const a of A) db.prepare('INSERT INTO allocations VALUES (?,?,?,?,?,?,?,?,?)').run(a.id, a.batch, a.subj, a.kind, a.len, a.day, a.p, a.fac, a.room);
      U.forEach((u, i) => db.prepare('INSERT INTO unallocated VALUES (?,?,?,?,?,?)').run(i, u.batch, u.subj, u.kind, u.len, u.why));
      db.prepare('INSERT INTO settings VALUES (?,?)').run('lunch', String(S.lunch));
      db.prepare('INSERT INTO settings VALUES (?,?)').run('meta', JSON.stringify(meta || {}));
    });
  }

  /** Returns {S, A, U, meta} in the shape the front end uses, or null when nothing is stored. */
  function loadState() {
    const lunch = db.prepare("SELECT value FROM settings WHERE key='lunch'").get();
    if (!lunch) return null;
    const links = db.prepare('SELECT subject_id, faculty_id FROM subject_faculty ORDER BY rowid').all();
    const S = {
      subjects: db.prepare('SELECT * FROM subjects ORDER BY position').all().map(r => ({ id: r.id, name: r.name, code: r.code, lec: r.lecture_hours, lab: r.lab_hours, cr: r.credits, fac: links.filter(l => l.subject_id === r.id).map(l => l.faculty_id) })),
      faculty: db.prepare('SELECT * FROM faculty ORDER BY position').all().map(r => ({ id: r.id, name: r.name, max: r.max_hours, pref: r.preference, off: JSON.parse(r.unavailable) })),
      rooms: db.prepare('SELECT * FROM classrooms ORDER BY position').all().map(r => ({ id: r.id, name: r.name, cap: r.capacity, lab: !!r.is_lab })),
      batches: db.prepare('SELECT * FROM batches ORDER BY position').all().map(r => ({ id: r.id, name: r.name, size: r.size })),
      lunch: +lunch.value,
    };
    const A = db.prepare('SELECT * FROM allocations ORDER BY id').all().map(r => ({ id: r.id, batch: r.batch_id, subj: r.subject_id, kind: r.kind, len: r.length, day: r.day, p: r.period, fac: r.faculty_id, room: r.room_id }));
    const U = db.prepare('SELECT * FROM unallocated ORDER BY position').all().map(r => ({ batch: r.batch_id, subj: r.subject_id, kind: r.kind, len: r.length, why: r.reason }));
    const meta = JSON.parse(db.prepare("SELECT value FROM settings WHERE key='meta'").get()?.value || '{}');
    return { S, A, U, meta };
  }

  const ping = () => db.prepare('SELECT 1 AS ok').get().ok === 1;
  return { saveState, loadState, clear, ping, close: () => db.close() };
}

module.exports = { openDb };
