// Store de sessão persistente em arquivo único, com escrita serializada
// (mesmo padrão usado em db.js) — evita o bug de renomear arquivo que
// travava o servidor no Windows com a lib session-file-store.
const fs = require('fs');
const path = require('path');
const session = require('express-session');

const SESSIONS_PATH = path.join(__dirname, '..', 'data', 'sessions.json');
const DEFAULT_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 dias

function ensureFile() {
  const dir = path.dirname(SESSIONS_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(SESSIONS_PATH)) fs.writeFileSync(SESSIONS_PATH, '{}');
}

function readAll() {
  ensureFile();
  try {
    return JSON.parse(fs.readFileSync(SESSIONS_PATH, 'utf-8'));
  } catch (e) {
    return {};
  }
}

function writeAll(data) {
  fs.writeFileSync(SESSIONS_PATH, JSON.stringify(data));
}

// fila serializada: garante que duas requisições concorrentes nunca
// pisem uma na escrita da outra (mesma técnica do db.js)
let queue = Promise.resolve();
function serialize(fn) {
  const result = queue.then(fn);
  queue = result.then(() => {}, () => {});
  return result;
}

class JsonFileStore extends session.Store {
  get(sid, cb) {
    serialize(() => {
      const all = readAll();
      const entry = all[sid];
      if (!entry || (entry.expires && entry.expires < Date.now())) {
        if (entry) { delete all[sid]; writeAll(all); }
        return null;
      }
      return entry.data;
    }).then((data) => cb(null, data || null)).catch((err) => cb(err));
  }

  set(sid, sessionData, cb) {
    serialize(() => {
      const all = readAll();
      const maxAge = sessionData.cookie && sessionData.cookie.maxAge;
      all[sid] = { data: sessionData, expires: Date.now() + (maxAge || DEFAULT_TTL_MS) };
      writeAll(all);
    }).then(() => cb && cb()).catch((err) => cb && cb(err));
  }

  destroy(sid, cb) {
    serialize(() => {
      const all = readAll();
      delete all[sid];
      writeAll(all);
    }).then(() => cb && cb()).catch((err) => cb && cb(err));
  }

  touch(sid, sessionData, cb) {
    this.set(sid, sessionData, cb);
  }
}

module.exports = JsonFileStore;
