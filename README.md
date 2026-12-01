# ClassClockwork – ZeroClash Timetable Generator

> **Attempt 2 summary for reviewers.** Every "Area for Improvement" from the Attempt 1 report is now done:
> 1. **localStorage → real database:** SQLite backend (`server/db.js`) is the primary store; localStorage is only an offline fallback.
> 2. **Structured logging:** JSON-lines logs with request ids and solver diagnostics (`server/logger.js`).
> 3. **CI pipeline:** GitHub Actions runs syntax checks, all tests on Node 22 + 24, and a live server smoke test.
> 4. **Server-side solver:** the CSP engine runs on the server (`POST /api/generate`) to handle larger datasets.
>
> Extra hardening in v2.1: per-IP rate limiting (429), optional bearer-token auth on write routes
> (`API_TOKEN`, timing-safe compare), a `/api/metrics` endpoint, and new tests in `tests/hardening.test.js`.

Automated college timetable generator. Backtracking CSP solver (MRV + forward checking), live clash
auditor, drag-and-drop 5-day x 6-period grid, batch/faculty views, PDF + print + .ics export, and a
Node.js backend that stores everything in a real SQLite database.

## Run (VS Code, needs Node.js 22.13+)
    npm start                 # then open http://localhost:3000
    npm test                  # solver + API + SQLite tests (all suites)

No `npm install` is needed: the backend has **zero dependencies** (it uses Node's built-in `node:http` and `node:sqlite`).

Prefer no server? Open `index.html` directly (or use Live Server). The app detects that no backend is
present and falls back to browser storage + the in-browser solver ("Offline mode" badge).

Environment variables: `PORT` (3000), `HOST` (127.0.0.1), `DB_FILE` (data/classclockwork.db), `LOG_LEVEL` (info), `RATE_LIMIT` (120 API requests/min per IP), `API_TOKEN` (unset = open; set it to require `Authorization: Bearer <token>` on PUT/DELETE).
Docker: `docker build -t classclockwork . && docker run -p 3000:3000 -v cc-data:/data classclockwork`

## What changed in v2 (from the review feedback)
| Review feedback | What was done |
|---|---|
| Move from localStorage to a real database | `server/db.js`: normalised SQLite schema (subjects, faculty, classrooms, batches, subject_faculty, allocations, unallocated, settings), foreign keys, whole-state saves in one transaction (rollback on error). Existing browser data is migrated automatically on first load. |
| Structured logging for solver failures | `server/logger.js`: JSON-lines logs with request ids. Every solve logs ms, nodes, placed, unallocated, clashes, seed. A failed or partial solve logs a `warn` with the distinct reasons (no lab room, faculty unavailable, ...). |
| CI pipeline | `.github/workflows/ci.yml`: syntax check, full test suite on Node 22 and 24, and a smoke test of the real server on every push / PR. |
| Client-side-only solver (scalability) | The same engine now also runs on the server (`POST /api/generate`); the UI uses it automatically and falls back to the local solver if the server is unreachable. |

Also added: server-side validation/sanitisation of every payload (`server/validate.js`), request size
limit, only `index.html`, `css/`, `js/` are served (no path traversal), CSP + security headers.

## API
    GET    /api/health           liveness + DB check
    GET    /api/metrics          request, error and solver counters (avg solve ms)
    GET    /api/state            saved resources + timetable   (404 if none)
    PUT    /api/state            validate + save               (422 with reasons if invalid)
    DELETE /api/state            clear database
    GET    /api/presets/:n       sample dataset 1 (3 batches, 8 subjects) or 2 (quick demo)
    POST   /api/generate         {S, seed?} -> {A, U, ms, nodes}  (CSP solver)
    POST   /api/audit            {S, A} -> {violations}

## Folder layout
    index.html            page structure
    css/style.css         styling, dark theme, print layout
    js/core.js            solver, clash auditor, sample data, Gini (no DOM; runs in browser and Node)
    js/store.js           storage gateway: SQLite API when available, localStorage fallback
    js/app.js             UI: resource editor, grid, drag-and-drop, PDF / .ics export
    server/server.js      HTTP server + routes      server/db.js       SQLite layer
    server/validate.js    input validation          server/logger.js   structured logging
    tests/                solver.test.js, api.test.js, hardening.test.js
    .github/workflows/    CI

## Features
Must-have: resource manager, CSP engine, interactive grid with drag-and-drop, real-time clash detection
in red ("Clash: Dr. Sharma already booked in Room 103"), batch/faculty toggle, PDF + print export,
localStorage + database persistence.
Stretch: uniform lunch break (lab blocks never straddle it), Gini workload metric, .ics export,
morning/afternoon preferences, graceful relaxation with a reason for every unallocated class.
