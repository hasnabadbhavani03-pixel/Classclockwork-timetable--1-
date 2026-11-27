'use strict';
/* Structured (JSON-lines) logger. One JSON object per line, ready for jq / log shippers.
   Level is controlled by LOG_LEVEL=debug|info|warn|error (default: info). */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

function createLogger({ level = process.env.LOG_LEVEL || 'info', write, base = {} } = {}) {
  const min = LEVELS[level] ?? LEVELS.info;
  const out = write || (line => process.stdout.write(line + '\n'));
  const make = ctx => {
    const log = (lvl, msg, fields) => {
      if (LEVELS[lvl] < min) return;
      const rec = { time: new Date().toISOString(), level: lvl, msg, ...ctx, ...fields };
      if (rec.err instanceof Error) rec.err = { name: rec.err.name, message: rec.err.message, stack: rec.err.stack };
      out(JSON.stringify(rec));
    };
    return {
      debug: (m, f) => log('debug', m, f),
      info: (m, f) => log('info', m, f),
      warn: (m, f) => log('warn', m, f),
      error: (m, f) => log('error', m, f),
      child: extra => make({ ...ctx, ...extra }),
    };
  };
  return make(base);
}

module.exports = { createLogger };
