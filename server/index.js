const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const JsonFileStore = require('./sessionStore');
const bcrypt = require('bcryptjs');
const http = require('http');
const { Server } = require('socket.io');
const multer = require('multer');
const cors = require('cors');

const { loadConfig } = require('./config');
const db = require('./db');
const { ApiError } = db;

const config = loadConfig();

// ---------- upload de mídia (fotos e áudios) ----------
const UPLOAD_DIR = path.join(__dirname, '..', 'data', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => cb(null, crypto.randomUUID() + path.extname(file.originalname || '').slice(0, 10))
  }),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/') || file.mimetype.startsWith('audio/')) return cb(null, true);
    cb(new Error('Tipo de arquivo não permitido. Envie apenas fotos ou áudios.'));
  }
});

// ---------- upload de foto de perfil ----------
const AVATAR_DIR = path.join(__dirname, '..', 'data', 'avatars');
fs.mkdirSync(AVATAR_DIR, { recursive: true });

const avatarUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, AVATAR_DIR),
    filename: (req, file, cb) => cb(null, crypto.randomUUID() + path.extname(file.originalname || '').slice(0, 10))
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) return cb(null, true);
    cb(new Error('Envie apenas uma imagem.'));
  }
});

// ---------- seed do administrador inicial ----------
(function seedAdmin() {
  const data = db.read();
  const hasAdmin = data.users.some((u) => u.role === 'admin');
  if (!hasAdmin) {
    data.users.push({
      id: crypto.randomUUID(),
      username: config.adminUsername,
      displayName: 'Administrador',
      passwordHash: bcrypt.hashSync(config.adminPassword, 10),
      role: 'admin',
      color: pickColor(config.adminUsername),
      createdAt: new Date().toISOString()
    });
    db.write(data);
  }
})();

function pickColor(seed) {
  const palette = ['#14428f', '#c97b1f', '#2e6b8f', '#8a4b2e', '#1f5aa8', '#5a3d6b', '#0a2c63', '#a85d1f'];
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return palette[hash % palette.length];
}

function publicUser(u) {
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    color: u.color,
    avatarUrl: u.avatarFilename ? '/api/avatars/' + u.avatarFilename : null
  };
}

// versão completa, só pra telas de administração — inclui dados cadastrais sensíveis
function adminUserView(u) {
  return {
    ...publicUser(u),
    email: u.email || '',
    cpf: u.cpf || '',
    phone: u.phone || '',
    birthDate: u.birthDate || '',
    sector: u.sector || '',
    createdAt: u.createdAt
  };
}

function dmConversationId(idA, idB) {
  return 'dm_' + [idA, idB].sort().join('_');
}

function findUser(data, id) {
  return data.users.find((u) => u.id === id);
}

function findGroup(data, id) {
  return data.groups.find((g) => g.id === id);
}

function canAccessConversation(data, user, conversationId) {
  if (conversationId.startsWith('dm_')) {
    const parts = conversationId.slice(3).split('_');
    return parts.includes(user.id);
  }
  if (conversationId.startsWith('grp_')) {
    const group = findGroup(data, conversationId);
    if (!group) return false;
    return user.role === 'admin' || group.members.includes(user.id);
  }
  return false;
}

function canManageGroup(user, group) {
  return user.role === 'admin' || (group.groupAdmins || []).includes(user.id);
}

// encapsula rotas async: erros ApiError viram resposta HTTP, outros erros seguem para o handler padrão do Express
function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res)).catch((err) => {
      if (err instanceof ApiError) return res.status(err.status).json({ error: err.message });
      next(err);
    });
  };
}

// ---------- app / sessão ----------
const corsOrigins = Array.isArray(config.corsOrigins) ? config.corsOrigins : [];
const corsOptions = { origin: corsOrigins, credentials: true };

const app = express();
const server = http.createServer(app);
const io = new Server(server, corsOrigins.length ? { cors: corsOptions } : {});

// atrás de um proxy reverso (Nginx/Caddy) com HTTPS, isso faz o Express confiar
// no cabeçalho X-Forwarded-* pra saber que a conexão é segura
if (config.trustProxy) app.set('trust proxy', 1);

if (corsOrigins.length) app.use(cors(corsOptions));

app.use(express.json());

const sessionMiddleware = session({
  store: new JsonFileStore(),
  secret: config.sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    // apps mobile (Capacitor) chamam a API de uma origem diferente (capacitor://localhost),
    // então o cookie de sessão precisa de sameSite:'none' — só funciona com secureCookies:true (HTTPS)
    sameSite: corsOrigins.length ? 'none' : 'lax',
    secure: !!config.secureCookies // true em produção com HTTPS: cookie só trafega criptografado
    // sem maxAge: cookie de sessão — o navegador descarta ao ser fechado,
    // desconectando o usuário automaticamente (a não ser que "remember" seja marcado no login)
  }
});
app.use(sessionMiddleware);
io.engine.use(sessionMiddleware);

app.get('/', (req, res) => {
  res.redirect(req.session.userId ? '/app.html' : '/login.html');
});

app.use(express.static(path.join(__dirname, '..', 'public'), {
  etag: false,
  lastModified: false,
  setHeaders: (res) => res.setHeader('Cache-Control', 'no-store')
}));

// ---------- proteção contra força bruta simples ----------
const failedAttempts = new Map(); // username -> { count, lockUntil }

function requireAuth(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: 'Não autenticado.' });
  const data = db.read();
  const user = findUser(data, req.session.userId);
  if (!user) return res.status(401).json({ error: 'Sessão inválida.' });
  req.user = user;
  req.dbData = data;
  next();
}

function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Apenas administradores.' });
  next();
}

// ---------- autenticação ----------
app.post('/api/login', (req, res) => {
  const { username, password, remember } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'Informe usuário e senha.' });

  const key = String(username).toLowerCase();
  const attempt = failedAttempts.get(key);
  if (attempt && attempt.lockUntil && attempt.lockUntil > Date.now()) {
    const minutes = Math.ceil((attempt.lockUntil - Date.now()) / 60000);
    return res.status(429).json({ error: `Muitas tentativas. Tente novamente em ${minutes} min.` });
  }

  const data = db.read();
  const user = data.users.find((u) => u.username.toLowerCase() === key);
  const ok = user && bcrypt.compareSync(password, user.passwordHash);

  if (!ok) {
    const next = { count: (attempt?.count || 0) + 1 };
    if (next.count >= 5) next.lockUntil = Date.now() + 15 * 60 * 1000;
    failedAttempts.set(key, next);
    return res.status(401).json({ error: 'Usuário ou senha inválidos.' });
  }

  failedAttempts.delete(key);
  req.session.userId = user.id;
  if (remember) {
    req.session.cookie.maxAge = 1000 * 60 * 60 * 24 * 14; // 14 dias, se "manter conectado" marcado
  } else {
    req.session.cookie.expires = false; // cookie de sessão: some quando o navegador fecha
  }
  res.json({ user: publicUser(user) });
});

app.post('/api/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get('/api/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

app.patch('/api/me/password', requireAuth, asyncRoute(async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword || newPassword.length < 6) {
    throw new ApiError(400, 'Senha atual e nova senha (mín. 6 caracteres) são obrigatórias.');
  }
  await db.update((data) => {
    const user = findUser(data, req.user.id);
    if (!user || !bcrypt.compareSync(currentPassword, user.passwordHash)) {
      throw new ApiError(401, 'Senha atual incorreta.');
    }
    user.passwordHash = bcrypt.hashSync(newPassword, 10);
  });
  res.json({ ok: true });
}));

app.post('/api/me/avatar', requireAuth, (req, res) => {
  avatarUpload.single('file')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message || 'Falha no upload.' });
    if (!req.file) return res.status(400).json({ error: 'Nenhuma imagem enviada.' });

    try {
      const user = await db.update((data) => {
        const u = findUser(data, req.user.id);
        const oldFilename = u.avatarFilename;
        u.avatarFilename = req.file.filename;
        if (oldFilename) fs.unlink(path.join(AVATAR_DIR, oldFilename), () => {});
        return u;
      });
      res.json({ user: publicUser(user) });
    } catch (err2) {
      fs.unlink(path.join(AVATAR_DIR, req.file.filename), () => {});
      throw err2;
    }
  });
});

app.delete('/api/me/avatar', requireAuth, asyncRoute(async (req, res) => {
  const user = await db.update((data) => {
    const u = findUser(data, req.user.id);
    if (u.avatarFilename) {
      fs.unlink(path.join(AVATAR_DIR, u.avatarFilename), () => {});
      u.avatarFilename = null;
    }
    return u;
  });
  res.json({ user: publicUser(user) });
}));

app.get('/api/avatars/:filename', requireAuth, (req, res) => {
  const { filename } = req.params;
  if (!/^[a-zA-Z0-9-]+\.[a-zA-Z0-9]+$/.test(filename)) return res.status(400).end();
  const owner = req.dbData.users.find((u) => u.avatarFilename === filename);
  if (!owner) return res.status(404).end();
  res.sendFile(path.join(AVATAR_DIR, filename));
});

// ---------- colaboradores (visão geral) ----------
app.get('/api/users', requireAuth, (req, res) => {
  res.json({ users: req.dbData.users.map(publicUser).filter((u) => u.id !== req.user.id) });
});

// ---------- conversas privadas ----------
app.get('/api/dms', requireAuth, (req, res) => {
  const data = req.dbData;
  const myReads = (data.reads && data.reads[req.user.id]) || {};
  const others = data.users.filter((u) => u.id !== req.user.id);
  const list = others.map((u) => {
    const conversationId = dmConversationId(req.user.id, u.id);
    const msgs = data.messages
      .filter((m) => m.conversationId === conversationId)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    const last = msgs[0];
    const lastReadAt = myReads[conversationId];
    const unreadCount = msgs.filter((m) => (
      m.senderId !== req.user.id && (!lastReadAt || new Date(m.createdAt) > new Date(lastReadAt))
    )).length;
    return {
      conversationId,
      contact: publicUser(u),
      lastMessage: last ? last.text : null,
      lastMessageAt: last ? last.createdAt : null,
      unreadCount
    };
  });
  list.sort((a, b) => {
    if (!a.lastMessageAt && !b.lastMessageAt) return a.contact.displayName.localeCompare(b.contact.displayName);
    if (!a.lastMessageAt) return 1;
    if (!b.lastMessageAt) return -1;
    return new Date(b.lastMessageAt) - new Date(a.lastMessageAt);
  });
  res.json({ conversations: list });
});

// marca uma conversa como lida até agora, para o colaborador logado
app.post('/api/conversations/:conversationId/read', requireAuth, asyncRoute(async (req, res) => {
  const { conversationId } = req.params;
  await db.update((data) => {
    if (!canAccessConversation(data, req.user, conversationId)) {
      throw new ApiError(403, 'Sem acesso a essa conversa.');
    }
    data.reads = data.reads || {};
    data.reads[req.user.id] = data.reads[req.user.id] || {};
    data.reads[req.user.id][conversationId] = new Date().toISOString();
  });
  res.json({ ok: true });
}));

// ---------- grupos ----------
function publicGroup(data, g) {
  return {
    id: g.id,
    name: g.name,
    description: g.description || '',
    members: g.members.map((id) => publicUser(findUser(data, id))).filter(Boolean),
    groupAdmins: g.groupAdmins || [],
    createdAt: g.createdAt
  };
}

app.get('/api/groups', requireAuth, (req, res) => {
  const data = req.dbData;
  const groups = data.groups.filter((g) => req.user.role === 'admin' || g.members.includes(req.user.id));
  const list = groups.map((g) => {
    const msgs = data.messages
      .filter((m) => m.conversationId === g.id)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    const last = msgs[0];
    return {
      ...publicGroup(data, g),
      lastMessage: last ? last.text : null,
      lastMessageAt: last ? last.createdAt : null
    };
  });
  list.sort((a, b) => {
    if (!a.lastMessageAt && !b.lastMessageAt) return a.name.localeCompare(b.name);
    if (!a.lastMessageAt) return 1;
    if (!b.lastMessageAt) return -1;
    return new Date(b.lastMessageAt) - new Date(a.lastMessageAt);
  });
  res.json({ groups: list });
});

// ---------- mensagens ----------
function publicAttachment(attachment) {
  if (!attachment) return null;
  return {
    type: attachment.type,
    url: '/api/files/' + attachment.filename,
    mimeType: attachment.mimeType,
    originalName: attachment.originalName
  };
}

app.get('/api/messages/:conversationId', requireAuth, (req, res) => {
  const data = req.dbData;
  const { conversationId } = req.params;
  if (!canAccessConversation(data, req.user, conversationId)) {
    return res.status(403).json({ error: 'Sem acesso a essa conversa.' });
  }
  const msgs = data.messages
    .filter((m) => m.conversationId === conversationId)
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
    .map((m) => ({
      id: m.id,
      conversationId: m.conversationId,
      text: m.text,
      attachment: publicAttachment(m.attachment),
      createdAt: m.createdAt,
      sender: publicUser(findUser(data, m.senderId))
    }));
  res.json({ messages: msgs });
});

app.post('/api/messages/:conversationId', requireAuth, asyncRoute(async (req, res) => {
  const { conversationId } = req.params;
  const { text } = req.body || {};
  if (!text || !text.trim()) throw new ApiError(400, 'Mensagem vazia.');

  const message = await db.update((data) => {
    if (!canAccessConversation(data, req.user, conversationId)) {
      throw new ApiError(403, 'Sem acesso a essa conversa.');
    }
    const msg = {
      id: crypto.randomUUID(),
      conversationId,
      senderId: req.user.id,
      text: text.trim().slice(0, 4000),
      attachment: null,
      createdAt: new Date().toISOString()
    };
    data.messages.push(msg);
    return msg;
  });

  const payload = { ...message, sender: publicUser(req.user) };
  io.to(conversationId).emit('message:new', payload);
  res.status(201).json({ message: payload });
}));

app.post('/api/messages/:conversationId/media', requireAuth, (req, res) => {
  const { conversationId } = req.params;
  if (!canAccessConversation(req.dbData, req.user, conversationId)) {
    return res.status(403).json({ error: 'Sem acesso a essa conversa.' });
  }
  upload.single('file')(req, res, async (err) => {
    if (err) return res.status(400).json({ error: err.message || 'Falha no upload.' });
    if (!req.file) return res.status(400).json({ error: 'Nenhum arquivo enviado.' });

    try {
      const message = await db.update((data) => {
        if (!canAccessConversation(data, req.user, conversationId)) {
          throw new ApiError(403, 'Sem acesso a essa conversa.');
        }
        const type = req.file.mimetype.startsWith('image/') ? 'image' : 'audio';
        const msg = {
          id: crypto.randomUUID(),
          conversationId,
          senderId: req.user.id,
          text: (req.body.caption || '').trim().slice(0, 4000) || null,
          attachment: {
            type,
            filename: req.file.filename,
            mimeType: req.file.mimetype,
            originalName: req.file.originalname
          },
          createdAt: new Date().toISOString()
        };
        data.messages.push(msg);
        return msg;
      });

      const payload = { ...message, attachment: publicAttachment(message.attachment), sender: publicUser(req.user) };
      io.to(conversationId).emit('message:new', payload);
      res.status(201).json({ message: payload });
    } catch (err2) {
      fs.unlink(path.join(UPLOAD_DIR, req.file.filename), () => {}); // não deixa arquivo órfão
      if (err2 instanceof ApiError) return res.status(err2.status).json({ error: err2.message });
      throw err2;
    }
  });
});

function conversationLabel(data, conversationId, currentUserId) {
  if (conversationId.startsWith('grp_')) {
    const g = findGroup(data, conversationId);
    return g ? g.name : 'Grupo';
  }
  const parts = conversationId.slice(3).split('_');
  const otherId = parts.find((id) => id !== currentUserId) || parts[0];
  const other = findUser(data, otherId);
  return other ? other.displayName : 'Conversa privada';
}

app.get('/api/media', requireAuth, (req, res) => {
  const data = req.dbData;
  const media = data.messages
    .filter((m) => m.attachment && m.attachment.type === 'image' && canAccessConversation(data, req.user, m.conversationId))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((m) => ({
      id: m.id,
      conversationId: m.conversationId,
      conversationType: m.conversationId.startsWith('grp_') ? 'group' : 'dm',
      conversationName: conversationLabel(data, m.conversationId, req.user.id),
      sender: publicUser(findUser(data, m.senderId)),
      attachment: publicAttachment(m.attachment),
      text: m.text,
      createdAt: m.createdAt
    }));
  res.json({ media });
});

// ---------- supervisão (admin): ver conversas privadas de qualquer colaborador ----------
app.get('/api/admin/users/:id/dms', requireAuth, requireAdmin, (req, res) => {
  const data = req.dbData;
  const target = findUser(data, req.params.id);
  if (!target) return res.status(404).json({ error: 'Colaborador não encontrado.' });

  const others = data.users.filter((u) => u.id !== target.id);
  const list = others.map((u) => {
    const conversationId = dmConversationId(target.id, u.id);
    const msgs = data.messages
      .filter((m) => m.conversationId === conversationId)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    const last = msgs[0];
    return {
      conversationId,
      contact: publicUser(u),
      lastMessage: last ? last.text : null,
      lastMessageAt: last ? last.createdAt : null
    };
  });
  list.sort((a, b) => {
    if (!a.lastMessageAt && !b.lastMessageAt) return a.contact.displayName.localeCompare(b.contact.displayName);
    if (!a.lastMessageAt) return 1;
    if (!b.lastMessageAt) return -1;
    return new Date(b.lastMessageAt) - new Date(a.lastMessageAt);
  });
  res.json({ conversations: list });
});

app.get('/api/admin/messages/:conversationId', requireAuth, requireAdmin, (req, res) => {
  const data = req.dbData;
  const { conversationId } = req.params;
  if (!conversationId.startsWith('dm_')) return res.status(400).json({ error: 'Conversa inválida.' });

  const msgs = data.messages
    .filter((m) => m.conversationId === conversationId)
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
    .map((m) => ({
      id: m.id,
      conversationId: m.conversationId,
      text: m.text,
      attachment: publicAttachment(m.attachment),
      createdAt: m.createdAt,
      sender: publicUser(findUser(data, m.senderId))
    }));
  res.json({ messages: msgs });
});

app.get('/api/files/:filename', requireAuth, (req, res) => {
  const data = req.dbData;
  const { filename } = req.params;
  if (!/^[a-zA-Z0-9-]+\.[a-zA-Z0-9]+$/.test(filename)) return res.status(400).end();

  const msg = data.messages.find((m) => m.attachment && m.attachment.filename === filename);
  if (!msg) return res.status(404).end();
  // admin pode ver mídia de qualquer DM (tela de supervisão); fora isso, regra normal de acesso
  const isAdminSupervisingDm = req.user.role === 'admin' && msg.conversationId.startsWith('dm_');
  if (!isAdminSupervisingDm && !canAccessConversation(data, req.user, msg.conversationId)) return res.status(403).end();

  res.setHeader('Content-Type', msg.attachment.mimeType);
  res.sendFile(path.join(UPLOAD_DIR, filename));
});

// ---------- administração: colaboradores ----------
app.get('/api/admin/users', requireAuth, requireAdmin, (req, res) => {
  res.json({ users: req.dbData.users.map(adminUserView) });
});

app.post('/api/admin/users', requireAuth, requireAdmin, asyncRoute(async (req, res) => {
  const { username, password, displayName, role, email, cpf, phone, birthDate, sector } = req.body || {};
  if (!username || !password || !displayName) {
    throw new ApiError(400, 'Usuário, senha e nome são obrigatórios.');
  }
  if (password.length < 6) throw new ApiError(400, 'Senha deve ter ao menos 6 caracteres.');

  const user = await db.update((data) => {
    const exists = data.users.some((u) => u.username.toLowerCase() === username.toLowerCase());
    if (exists) throw new ApiError(409, 'Já existe um colaborador com esse usuário.');
    const u = {
      id: crypto.randomUUID(),
      username: username.trim(),
      displayName: displayName.trim(),
      passwordHash: bcrypt.hashSync(password, 10),
      role: role === 'admin' ? 'admin' : 'user',
      color: pickColor(username),
      email: (email || '').trim(),
      cpf: (cpf || '').trim(),
      phone: (phone || '').trim(),
      birthDate: (birthDate || '').trim(),
      sector: (sector || '').trim(),
      createdAt: new Date().toISOString()
    };
    data.users.push(u);
    return u;
  });
  res.status(201).json({ user: adminUserView(user) });
}));

app.patch('/api/admin/users/:id', requireAuth, requireAdmin, asyncRoute(async (req, res) => {
  const { displayName, role, password, email, cpf, phone, birthDate, sector } = req.body || {};
  if (password && password.length < 6) throw new ApiError(400, 'Senha deve ter ao menos 6 caracteres.');

  const user = await db.update((data) => {
    const u = findUser(data, req.params.id);
    if (!u) throw new ApiError(404, 'Colaborador não encontrado.');
    if (displayName) u.displayName = displayName.trim();
    if (role === 'admin' || role === 'user') u.role = role;
    if (password) u.passwordHash = bcrypt.hashSync(password, 10);
    if (email !== undefined) u.email = email.trim();
    if (cpf !== undefined) u.cpf = cpf.trim();
    if (phone !== undefined) u.phone = phone.trim();
    if (birthDate !== undefined) u.birthDate = birthDate.trim();
    if (sector !== undefined) u.sector = sector.trim();
    return u;
  });
  res.json({ user: adminUserView(user) });
}));

app.delete('/api/admin/users/:id', requireAuth, requireAdmin, asyncRoute(async (req, res) => {
  if (req.params.id === req.user.id) throw new ApiError(400, 'Você não pode remover a si mesmo.');

  await db.update((data) => {
    const idx = data.users.findIndex((u) => u.id === req.params.id);
    if (idx === -1) throw new ApiError(404, 'Colaborador não encontrado.');
    data.users.splice(idx, 1);
    data.groups.forEach((g) => {
      g.members = g.members.filter((m) => m !== req.params.id);
      g.groupAdmins = (g.groupAdmins || []).filter((m) => m !== req.params.id);
    });
  });
  res.json({ ok: true });
}));

// ---------- administração: grupos ----------
app.post('/api/admin/groups', requireAuth, requireAdmin, asyncRoute(async (req, res) => {
  const { name, description, memberIds } = req.body || {};
  if (!name || !name.trim()) throw new ApiError(400, 'Nome do grupo é obrigatório.');

  const group = await db.update((data) => {
    const members = Array.isArray(memberIds) ? memberIds.filter((id) => findUser(data, id)) : [];
    const g = {
      id: 'grp_' + crypto.randomUUID(),
      name: name.trim(),
      description: (description || '').trim(),
      members,
      groupAdmins: [],
      createdBy: req.user.id,
      createdAt: new Date().toISOString()
    };
    data.groups.push(g);
    return publicGroup(data, g);
  });
  res.status(201).json({ group });
}));

app.patch('/api/admin/groups/:id', requireAuth, requireAdmin, asyncRoute(async (req, res) => {
  const { name, description } = req.body || {};

  const group = await db.update((data) => {
    const g = findGroup(data, req.params.id);
    if (!g) throw new ApiError(404, 'Grupo não encontrado.');
    if (name) g.name = name.trim();
    if (description !== undefined) g.description = description.trim();
    return publicGroup(data, g);
  });
  res.json({ group });
}));

app.delete('/api/admin/groups/:id', requireAuth, requireAdmin, asyncRoute(async (req, res) => {
  await db.update((data) => {
    const idx = data.groups.findIndex((g) => g.id === req.params.id);
    if (idx === -1) throw new ApiError(404, 'Grupo não encontrado.');
    data.groups.splice(idx, 1);
    data.messages = data.messages.filter((m) => m.conversationId !== req.params.id);
  });
  res.json({ ok: true });
}));

app.post('/api/admin/groups/:id/members', requireAuth, asyncRoute(async (req, res) => {
  const { userId } = req.body || {};

  const group = await db.update((data) => {
    const g = findGroup(data, req.params.id);
    if (!g) throw new ApiError(404, 'Grupo não encontrado.');
    if (!canManageGroup(req.user, g)) throw new ApiError(403, 'Apenas administradores do grupo.');
    if (!findUser(data, userId)) throw new ApiError(404, 'Colaborador não encontrado.');
    if (!g.members.includes(userId)) g.members.push(userId);
    return publicGroup(data, g);
  });
  io.to(req.params.id).emit('group:updated', group);
  res.json({ group });
}));

app.delete('/api/admin/groups/:id/members/:userId', requireAuth, asyncRoute(async (req, res) => {
  const group = await db.update((data) => {
    const g = findGroup(data, req.params.id);
    if (!g) throw new ApiError(404, 'Grupo não encontrado.');
    if (!canManageGroup(req.user, g)) throw new ApiError(403, 'Apenas administradores do grupo.');
    g.members = g.members.filter((m) => m !== req.params.userId);
    g.groupAdmins = (g.groupAdmins || []).filter((m) => m !== req.params.userId);
    return publicGroup(data, g);
  });
  io.to(req.params.id).emit('group:updated', group);
  res.json({ group });
}));

app.patch('/api/admin/groups/:id/admins', requireAuth, requireAdmin, asyncRoute(async (req, res) => {
  const { userId, isGroupAdmin } = req.body || {};

  const group = await db.update((data) => {
    const g = findGroup(data, req.params.id);
    if (!g) throw new ApiError(404, 'Grupo não encontrado.');
    if (!g.members.includes(userId)) {
      throw new ApiError(400, 'O colaborador precisa ser membro do grupo antes de virar administrador dele.');
    }
    g.groupAdmins = g.groupAdmins || [];
    if (isGroupAdmin) {
      if (!g.groupAdmins.includes(userId)) g.groupAdmins.push(userId);
    } else {
      g.groupAdmins = g.groupAdmins.filter((m) => m !== userId);
    }
    return publicGroup(data, g);
  });
  io.to(req.params.id).emit('group:updated', group);
  res.json({ group });
}));

// ---------- socket.io (tempo real) ----------
// presença online/offline: conta quantos sockets (abas/dispositivos) cada
// usuário tem abertos. Só fica "offline" quando o último socket cai — o que
// só acontece por perda de rede ou fechamento da aba (evento nativo do
// socket.io, sem timers de "ausente" nem lógica manual).
const onlineCounts = new Map(); // userId -> quantidade de sockets ativos

io.on('connection', (socket) => {
  const sess = socket.request.session;
  if (!sess || !sess.userId) {
    socket.disconnect(true);
    return;
  }
  const userId = sess.userId;

  const prevCount = onlineCounts.get(userId) || 0;
  onlineCounts.set(userId, prevCount + 1);
  if (prevCount === 0) {
    io.emit('presence:update', { userId, online: true });
  }
  socket.emit('presence:snapshot', Array.from(onlineCounts.keys()));

  socket.on('conversation:join', (conversationId) => {
    const data = db.read();
    const user = findUser(data, userId);
    if (user && typeof conversationId === 'string' && canAccessConversation(data, user, conversationId)) {
      socket.join(conversationId);
    }
  });

  socket.on('typing', ({ conversationId }) => {
    if (typeof conversationId === 'string') {
      socket.to(conversationId).emit('typing', { conversationId, userId });
    }
  });

  socket.on('disconnect', () => {
    const count = (onlineCounts.get(userId) || 1) - 1;
    if (count <= 0) {
      onlineCounts.delete(userId);
      io.emit('presence:update', { userId, online: false });
    } else {
      onlineCounts.set(userId, count);
    }
  });
});

// rede de segurança: um erro inesperado não pode derrubar o servidor inteiro
// (foi exatamente isso que aconteceu antes — um erro numa única requisição matou o processo)
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err);
});
process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err);
});

const PORT = config.port || 3000;
server.listen(PORT, () => {
  console.log(`[redeiol] servidor rodando em http://localhost:${PORT}`);
});
