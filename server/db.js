const fs = require('fs');
const path = require('path');

const DB_PATH = path.join(__dirname, '..', 'data', 'db.json');

function ensureDb() {
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(
      DB_PATH,
      JSON.stringify({ users: [], groups: [], messages: [] }, null, 2)
    );
  }
}

function read() {
  ensureDb();
  return JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
}

function write(data) {
  fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
}

// Serializa toda leitura+mutação+escrita numa fila, para que requisições concorrentes
// nunca sobrescrevam a mudança umas das outras (perda silenciosa de mensagens).
let queue = Promise.resolve();
function update(mutator) {
  const result = queue.then(async () => {
    const data = read();
    const ret = await mutator(data);
    write(data);
    return ret;
  });
  queue = result.then(() => {}, () => {}); // nunca trava a fila por causa de um erro
  return result;
}

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

module.exports = { read, write, update, ApiError };
