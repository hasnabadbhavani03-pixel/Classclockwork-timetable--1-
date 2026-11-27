/* Storage + solver gateway. Prefers the Node/SQLite backend (/api/*); if the page is opened straight
   from disk or a plain static server, it falls back to localStorage and the in-browser solver.
   The rest of the UI only calls Store.init / load / save / generate and never cares which mode is active. */
const Store = (() => {
  const KEY = 'cc.v1', HDR = { 'Content-Type': 'application/json' };
  let mode = 'local', timer = null, pending = null;
  const badge = (txt, cls = '') => { const b = document.getElementById('store'); if (b) { b.textContent = txt; b.className = 'badge ' + cls; } };
  const ready = () => badge(mode === 'server' ? '● Saved to SQLite database' : '○ Offline mode: saved in this browser', mode === 'server' ? 'ok' : '');
  const localLoad = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
  const localSave = d => { try { localStorage.setItem(KEY, JSON.stringify(d)); return true; } catch { return false; } };

  async function init() {
    try {
      const r = await fetch('/api/health', { cache: 'no-store' });
      const j = r.ok ? await r.json() : null;
      if (j && j.status === 'ok') mode = 'server';
    } catch { /* no backend reachable: stay in local mode */ }
    ready();
  }

  async function load() {
    if (mode === 'server') {
      try {
        const r = await fetch('/api/state', { cache: 'no-store' });
        if (r.ok) return await r.json();
        if (r.status === 404) { const old = localLoad(); if (old && old.S) { flush(old); return old; } return null; } // migrate old browser data
      } catch { mode = 'local'; badge('⚠ Server unreachable: using browser storage', 'bad'); }
    }
    return localLoad();
  }

  async function flush(data) {
    localSave(data); // always keep a browser copy as a safety net
    if (mode !== 'server') return ready();
    badge('Saving…');
    try {
      const r = await fetch('/api/state', { method: 'PUT', headers: HDR, body: JSON.stringify(data) });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error((j.details && j.details[0]) || j.error || r.status); }
      ready();
    } catch (e) { badge('⚠ Not saved to database: ' + e.message, 'bad'); }
  }

  function save(data) { pending = data; clearTimeout(timer); timer = setTimeout(() => { const d = pending; pending = null; flush(d); }, 350); }

  async function generate(S, seed) {
    if (mode === 'server') {
      try {
        const r = await fetch('/api/generate', { method: 'POST', headers: HDR, body: JSON.stringify({ S, seed }) });
        if (r.ok) return await r.json();
        console.warn('Server solver refused the request, using local solver:', r.status);
      } catch (e) { console.warn('Server solver unreachable, using local solver', e); }
    }
    await new Promise(r => setTimeout(r, 30)); // let the "Generating…" label paint first
    return CC.solve(S, 1400, seed);
  }

  return { init, load, save, generate, get mode() { return mode; } };
})();
