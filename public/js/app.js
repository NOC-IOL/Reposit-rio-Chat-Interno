(function () {
  const state = {
    me: null,
    tab: 'dms',
    dms: [],
    groups: [],
    users: [],
    active: null, // { type: 'dm'|'group', conversationId, title, subtitle, members? }
    activeMessages: [],
    search: '',
    socket: null,
    typingTimeout: null,
    onlineUserIds: new Set(),
    dmFilter: 'all'
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  // ---------- efeito de toque (ripple) ao clicar ----------
  function spawnRipple(host, x, y) {
    const rect = host.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height) * 1.4;
    const span = document.createElement('span');
    span.className = 'ripple' + (host.dataset.rippleDark ? ' dark' : '');
    span.style.width = span.style.height = size + 'px';
    span.style.left = (x - rect.left - size / 2) + 'px';
    span.style.top = (y - rect.top - size / 2) + 'px';
    host.appendChild(span);
    span.addEventListener('animationend', () => span.remove());
  }
  document.addEventListener('click', (e) => {
    const host = e.target.closest('.ripple-host');
    if (host) spawnRipple(host, e.clientX, e.clientY);
  });

  function initials(name) {
    if (!name) return '?';
    const parts = name.trim().split(/\s+/);
    return ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase();
  }

  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    if (sameDay) return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
  }

  function refreshMyAvatar() {
    $('#my-avatar').replaceWith(Object.assign(
      avatarEl(state.me.displayName, state.me.color, false, state.me.avatarUrl),
      { id: 'my-avatar' }
    ));
    $('#remove-avatar-btn').hidden = !state.me.avatarUrl;
  }

  function avatarEl(name, color, group, avatarUrl) {
    const span = document.createElement('span');
    span.className = 'avatar' + (group ? ' group' : '');
    if (avatarUrl) {
      span.style.background = color || '#555';
      const img = document.createElement('img');
      img.src = window.apiUrl(avatarUrl);
      img.alt = name || '';
      span.appendChild(img);
    } else {
      span.style.background = color || '#555';
      span.textContent = initials(name);
    }
    return span;
  }

  // avatar com bolinha de status (verde = online, cinza = offline).
  // o status vem só da conexão real do socket — fica online enquanto o
  // colaborador tem a aba aberta e conectada à rede, e cai automaticamente
  // quando a aba fecha ou a rede do aparelho cai.
  function avatarWithPresence(name, color, avatarUrl, userId, group) {
    const wrap = document.createElement('span');
    wrap.className = 'avatar-presence-wrap';
    wrap.appendChild(avatarEl(name, color, group, avatarUrl));
    if (userId) {
      const dot = document.createElement('span');
      dot.className = 'presence-dot' + (state.onlineUserIds.has(userId) ? ' online' : '');
      dot.dataset.presenceUser = userId;
      wrap.appendChild(dot);
    }
    return wrap;
  }

  function updatePresenceDom(userId) {
    const online = state.onlineUserIds.has(userId);
    $$(`.presence-dot[data-presence-user="${userId}"]`).forEach((dot) => {
      dot.classList.toggle('online', online);
    });
    if (state.active && state.active.type === 'dm' && state.active.userId === userId) {
      const chatSub = $('#chat-subtitle');
      if (chatSub) chatSub.textContent = online ? 'Online' : 'Conversa privada';
      const infoSub = $('#info-sub');
      if (infoSub) infoSub.textContent = online ? 'Online' : 'Conversa privada';
    }
  }

  async function api(url, opts) {
    const res = await fetch(window.apiUrl(url), {
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      ...opts
    });
    let data = {};
    try { data = await res.json(); } catch (_) {}
    if (!res.ok) throw new Error(data.error || 'Erro na requisição.');
    return data;
  }

  // ---------- toast / confirm / prompt próprios (evita diálogos nativos do navegador) ----------
  function showToast(message, isError) {
    const toast = document.createElement('div');
    toast.className = 'toast' + (isError ? ' toast-error' : '');
    toast.textContent = message;
    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('show'));
    setTimeout(() => {
      toast.classList.remove('show');
      setTimeout(() => toast.remove(), 250);
    }, 2800);
  }

  function customConfirm(message) {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay';
      overlay.innerHTML = `
        <div class="modal" style="max-width:360px">
          <p style="margin:0 0 20px;font-size:14px;line-height:1.5;">${escapeHtml(message)}</p>
          <div class="modal-actions">
            <button type="button" class="ghost-btn" data-action="cancel">Cancelar</button>
            <button type="button" class="primary-btn" data-action="ok">Confirmar</button>
          </div>
        </div>`;
      document.body.appendChild(overlay);
      const cleanup = (result) => { overlay.remove(); resolve(result); };
      overlay.addEventListener('click', (e) => { if (e.target === overlay) cleanup(false); });
      overlay.querySelector('[data-action="cancel"]').onclick = () => cleanup(false);
      overlay.querySelector('[data-action="ok"]').onclick = () => cleanup(true);
    });
  }

  function customPrompt(message, opts) {
    opts = opts || {};
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay';
      overlay.innerHTML = `
        <div class="modal" style="max-width:360px">
          <p style="margin:0 0 12px;font-size:14px;line-height:1.5;">${escapeHtml(message)}</p>
          <input type="text" id="custom-prompt-input" autocomplete="off" />
          <p class="modal-error" id="custom-prompt-error"></p>
          <div class="modal-actions">
            <button type="button" class="ghost-btn" data-action="cancel">Cancelar</button>
            <button type="button" class="primary-btn" data-action="ok">OK</button>
          </div>
        </div>`;
      document.body.appendChild(overlay);
      const input = overlay.querySelector('#custom-prompt-input');
      const errorEl = overlay.querySelector('#custom-prompt-error');
      input.focus();
      const cleanup = (result) => { overlay.remove(); resolve(result); };
      const confirm = () => {
        const val = input.value.trim();
        if (opts.minlength && val.length < opts.minlength) {
          errorEl.textContent = `Mínimo de ${opts.minlength} caracteres.`;
          return;
        }
        cleanup(val);
      };
      overlay.addEventListener('click', (e) => { if (e.target === overlay) cleanup(null); });
      overlay.querySelector('[data-action="cancel"]').onclick = () => cleanup(null);
      overlay.querySelector('[data-action="ok"]').onclick = confirm;
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') confirm(); });
    });
  }

  // ---------- boot ----------
  async function boot() {
    try {
      const { user } = await api('/api/me');
      state.me = user;
    } catch (_) {
      window.location.replace('/login.html');
      return;
    }

    $('#my-name').textContent = state.me.displayName;
    refreshMyAvatar();
    if (state.me.role === 'admin') {
      $('#admin-btn').hidden = false;
      $('#supervision-btn').hidden = false;
    }

    connectSocket();
    wireGlobalUI();
    slideRailIndicator($('.rail-btn[data-rail="dms"]'));
    slideFilterChipIndicator($('.filter-chip[data-filter="all"]'));
    await Promise.all([loadDms(), loadGroups(), loadUsers()]);
  }

  function connectSocket() {
    state.socket = window.API_BASE
      ? io(window.API_BASE, { withCredentials: true })
      : io();
    state.socket.on('message:new', (msg) => {
      if (state.active && state.active.conversationId === msg.conversationId) {
        appendMessage(msg, true);
        state.activeMessages = state.activeMessages || [];
        state.activeMessages.push(msg);
        if (msg.attachment && msg.attachment.type === 'image') renderMediaGrid();
      }
      bumpPreview(msg);
    });
    state.socket.on('group:updated', () => {
      loadGroups();
      if (state.active && state.active.type === 'group' && state.active.conversationId) {
        // refresh header/members if the open group changed
        openConversationById(state.active.conversationId, true);
      }
    });
    state.socket.on('typing', ({ conversationId, userId }) => {
      if (!state.active || state.active.conversationId !== conversationId || userId === state.me.id) return;
      const el = $('#typing-indicator');
      el.hidden = false;
      clearTimeout(state.typingTimeout);
      state.typingTimeout = setTimeout(() => (el.hidden = true), 2000);
    });
    state.socket.on('presence:snapshot', (onlineIds) => {
      state.onlineUserIds = new Set(onlineIds || []);
      renderDmList();
      if (state.active && state.active.type === 'dm') updatePresenceDom(state.active.userId);
    });
    state.socket.on('presence:update', ({ userId, online }) => {
      if (online) state.onlineUserIds.add(userId);
      else state.onlineUserIds.delete(userId);
      updatePresenceDom(userId);
    });
  }

  function bumpPreview(msg) {
    const isGroup = msg.conversationId.startsWith('grp_');
    const list = isGroup ? state.groups : state.dms;
    const item = list.find((x) => (isGroup ? x.id : x.conversationId) === msg.conversationId);
    if (item) {
      item.lastMessage = msg.text;
      item.lastMessageAt = msg.createdAt;
      if (!isGroup && msg.senderId !== state.me.id) {
        const isOpen = state.active && state.active.conversationId === msg.conversationId;
        if (isOpen) {
          item.unreadCount = 0;
          markConversationRead(msg.conversationId);
        } else {
          item.unreadCount = (item.unreadCount || 0) + 1;
        }
      }
    }
    if (isGroup) renderGroupList(); else renderDmList();
  }

  async function markConversationRead(conversationId) {
    try { await api('/api/conversations/' + encodeURIComponent(conversationId) + '/read', { method: 'POST' }); } catch (_) {}
  }

  // ---------- carregamento de listas ----------
  async function loadDms() {
    const { conversations } = await api('/api/dms');
    state.dms = conversations;
    renderDmList();
  }

  async function loadGroups() {
    const { groups } = await api('/api/groups');
    state.groups = groups;
    renderGroupList();
    groups.forEach((g) => state.socket && state.socket.emit('conversation:join', g.id));
  }

  async function loadUsers() {
    const { users } = await api('/api/users');
    state.users = users;
    state.dms.forEach((d) => state.socket && state.socket.emit('conversation:join', d.conversationId));
  }

  // ---------- listas (sidebar) ----------
  function updateUnreadFilterBadge() {
    const badge = $('#unread-filter-badge');
    if (!badge) return;
    const count = state.dms.filter((d) => (d.unreadCount || 0) > 0).length;
    badge.hidden = count === 0;
    badge.textContent = count > 99 ? '99+' : String(count);
  }

  function renderDmList() {
    const el = $('#dm-list');
    el.innerHTML = '';
    updateUnreadFilterBadge();
    const q = state.search.toLowerCase();
    let items = state.dms.filter((d) => d.contact.displayName.toLowerCase().includes(q));
    if (state.dmFilter === 'unread') items = items.filter((d) => (d.unreadCount || 0) > 0);
    if (!items.length) {
      el.innerHTML = `<div class="list-empty">${state.dmFilter === 'unread' ? 'Nenhuma conversa não lida.' : 'Nenhuma conversa encontrada.'}</div>`;
      return;
    }
    items.forEach((d) => {
      const unread = d.unreadCount || 0;
      const row = document.createElement('div');
      row.className = 'list-item ripple-host'
        + (state.active && state.active.conversationId === d.conversationId ? ' active' : '')
        + (unread > 0 ? ' unread' : '');
      row.dataset.rippleDark = '1';
      row.appendChild(avatarWithPresence(d.contact.displayName, d.contact.color, d.contact.avatarUrl, d.contact.id));
      const body = document.createElement('div');
      body.className = 'list-item-body';
      body.innerHTML = `
        <div class="list-item-top">
          <span class="list-item-name">${escapeHtml(d.contact.displayName)}</span>
          <span class="list-item-time">${fmtTime(d.lastMessageAt)}</span>
        </div>
        <div class="list-item-preview">${escapeHtml(d.lastMessage || 'Nenhuma mensagem ainda')}</div>
      `;
      row.appendChild(body);
      if (unread > 0) {
        const badge = document.createElement('span');
        badge.className = 'unread-badge';
        badge.textContent = unread > 99 ? '99+' : String(unread);
        row.appendChild(badge);
      }
      row.addEventListener('click', () => openDm(d));
      el.appendChild(row);
    });
  }

  function renderGroupList() {
    const el = $('#group-list');
    el.innerHTML = '';
    const q = state.search.toLowerCase();
    const items = state.groups.filter((g) => g.name.toLowerCase().includes(q));
    if (!items.length) {
      el.innerHTML = '<div class="list-empty">Nenhum grupo. Peça a um administrador para te adicionar.</div>';
      return;
    }
    items.forEach((g) => {
      const row = document.createElement('div');
      row.className = 'list-item ripple-host' + (state.active && state.active.conversationId === g.id ? ' active' : '');
      row.dataset.rippleDark = '1';
      row.appendChild(avatarEl(g.name, '#8a4b2e', true));
      const body = document.createElement('div');
      body.className = 'list-item-body';
      body.innerHTML = `
        <div class="list-item-top">
          <span class="list-item-name">${escapeHtml(g.name)} <span class="list-item-lock" title="Grupo fechado — membros definidos pelo administrador">🔒</span></span>
          <span class="list-item-time">${fmtTime(g.lastMessageAt)}</span>
        </div>
        <div class="list-item-preview">${escapeHtml(g.lastMessage || (g.members.length + ' membro(s)'))}</div>
      `;
      row.appendChild(body);
      row.addEventListener('click', () => openGroup(g));
      el.appendChild(row);
    });
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str == null ? '' : String(str);
    return div.innerHTML;
  }

  // ---------- abrir conversa ----------
  function openDm(d) {
    if (mediaRecorder && mediaRecorder.state === 'recording') stopRecording(true);
    state.active = { type: 'dm', conversationId: d.conversationId, title: d.contact.displayName, color: d.contact.color, avatarUrl: d.contact.avatarUrl, userId: d.contact.id };
    state.activeMessages = [];
    showChatShell();
    $('#chat-avatar').replaceWith(Object.assign(avatarWithPresence(d.contact.displayName, d.contact.color, d.contact.avatarUrl, d.contact.id), { id: 'chat-avatar' }));
    $('#chat-title').textContent = d.contact.displayName;
    $('#chat-subtitle').textContent = state.onlineUserIds.has(d.contact.id) ? 'Online' : 'Conversa privada';
    if (d.unreadCount) {
      d.unreadCount = 0;
      markConversationRead(d.conversationId);
    }
    renderDmList();
    loadMessages(d.conversationId);
    refreshInfoPanel();
    state.socket.emit('conversation:join', d.conversationId);
  }

  function openGroup(g) {
    if (mediaRecorder && mediaRecorder.state === 'recording') stopRecording(true);
    state.active = { type: 'group', conversationId: g.id, title: g.name, members: g.members };
    state.activeMessages = [];
    showChatShell();
    $('#chat-avatar').replaceWith(Object.assign(avatarEl(g.name, '#8a4b2e', true), { id: 'chat-avatar' }));
    $('#chat-title').textContent = g.name;
    $('#chat-subtitle').textContent = `Grupo · ${g.members.length} membro(s)`;
    renderGroupList();
    loadMessages(g.id);
    refreshInfoPanel();
    state.socket.emit('conversation:join', g.id);
  }

  function openConversationById(conversationId, silent) {
    if (conversationId.startsWith('grp_')) {
      const g = state.groups.find((x) => x.id === conversationId);
      if (g) {
        state.active.members = g.members;
        $('#chat-subtitle').textContent = `Grupo · ${g.members.length} membro(s)`;
        refreshInfoPanel();
      }
    }
  }

  // ---------- trilho: troca de aba (conversas / grupos / fotos / supervisão) ----------
  function slideRailIndicator(btn) {
    const indicator = $('#rail-indicator');
    const container = btn.closest('.rail');
    const containerRect = container.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    indicator.style.transform = `translateY(${btnRect.top - containerRect.top}px)`;
  }

  function setRailTab(tab) {
    state.tab = tab;
    let activeBtn = null;
    $$('.rail-btn[data-rail]').forEach((b) => {
      const isActive = b.dataset.rail === tab;
      b.classList.toggle('active', isActive);
      if (isActive) activeBtn = b;
    });
    if (activeBtn) slideRailIndicator(activeBtn);

    const isPhotos = tab === 'photos';
    const isSupervision = tab === 'supervision';
    $('#list-panel').hidden = isPhotos || isSupervision;
    $('#photo-library').hidden = !isPhotos;
    $('#supervision-view').hidden = !isSupervision;
    $('#new-chat-btn').hidden = tab !== 'dms';

    if (isPhotos) {
      $('#chat-empty').hidden = true;
      $('#chat-active').hidden = true;
      $('#info-panel').hidden = true;
      loadPhotoLibrary();
    } else if (isSupervision) {
      $('#chat-empty').hidden = true;
      $('#chat-active').hidden = true;
      $('#info-panel').hidden = true;
      openSupervisionView();
    } else {
      $('#dm-list').hidden = tab !== 'dms';
      $('#group-list').hidden = tab !== 'groups';
      $('#dm-filter-chips').hidden = tab !== 'dms';
      $('#list-title').textContent = tab === 'dms' ? 'Conversas' : 'Grupos';
      if (state.active) {
        showChatShell();
      } else {
        $('#chat-empty').hidden = false;
        $('#chat-active').hidden = true;
      }
    }
  }

  // ---------- filtro de conversas: tudo / não lidas ----------
  function slideFilterChipIndicator(btn) {
    const indicator = $('#filter-chip-indicator');
    if (!indicator || !btn) return;
    const container = btn.parentElement;
    const containerRect = container.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    indicator.style.width = btnRect.width + 'px';
    indicator.style.transform = `translateX(${btnRect.left - containerRect.left}px)`;
  }

  function setDmFilter(filter) {
    state.dmFilter = filter;
    let activeBtn = null;
    $$('.filter-chip[data-filter]').forEach((b) => {
      const isActive = b.dataset.filter === filter;
      b.classList.toggle('active', isActive);
      if (isActive) activeBtn = b;
    });
    if (activeBtn) slideFilterChipIndicator(activeBtn);
    renderDmList();
  }

  // ---------- biblioteca de fotos ----------
  function fmtFullDate(iso) {
    const d = new Date(iso);
    return d.toLocaleDateString('pt-BR') + ' · ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }

  async function loadPhotoLibrary() {
    const grid = $('#photo-library-grid');
    grid.innerHTML = '<div class="list-empty">Carregando...</div>';
    const { media } = await api('/api/media');
    state.mediaLibrary = media;
    grid.innerHTML = '';
    if (!media.length) {
      grid.innerHTML = '<div class="list-empty">Nenhuma foto enviada ainda.</div>';
      return;
    }
    media.forEach((m) => {
      const cell = document.createElement('div');
      cell.className = 'photo-cell ripple-host';
      const img = document.createElement('img');
      img.src = window.apiUrl(m.attachment.url);
      img.loading = 'lazy';
      img.alt = 'Foto enviada';
      cell.appendChild(img);
      const overlay = document.createElement('div');
      overlay.className = 'photo-cell-overlay';
      const label = m.conversationType === 'group' ? `Grupo ${m.conversationName}` : m.conversationName;
      overlay.innerHTML = `
        <div class="photo-cell-sender">${escapeHtml(m.sender.displayName)}</div>
        <div class="photo-cell-meta">${escapeHtml(label)} · ${fmtFullDate(m.createdAt)}</div>
      `;
      cell.appendChild(overlay);
      cell.addEventListener('click', () => openLightbox(m));
      grid.appendChild(cell);
    });
  }

  function openLightbox(m) {
    $('#lightbox-image').src = window.apiUrl(m.attachment.url);
    $('#lightbox-sender').textContent = m.sender.displayName;
    const label = m.conversationType === 'group' ? 'Grupo: ' + m.conversationName : m.conversationName;
    $('#lightbox-meta').textContent = label + ' · ' + fmtFullDate(m.createdAt);
    $('#lightbox-reply-btn').onclick = () => {
      closeModal('photo-lightbox');
      goToConversationAndReply(m);
    };
    openModal('photo-lightbox');
  }

  function goToConversationAndReply(m) {
    if (m.conversationType === 'group') {
      setRailTab('groups');
      const g = state.groups.find((x) => x.id === m.conversationId);
      if (g) openGroup(g);
    } else {
      setRailTab('dms');
      const d = state.dms.find((x) => x.conversationId === m.conversationId);
      if (d) openDm(d);
    }
    setTimeout(() => $('#composer-input').focus(), 100);
  }

  // ---------- supervisão (admin): ver conversas de qualquer colaborador ----------
  function openSupervisionView() {
    state.supervisionMode = 'users';
    state.supervisionTargetUser = null;
    $('#supervision-search').value = '';
    $('#supervision-sidebar-title').textContent = 'Colaboradores';
    $('#supervision-back-btn').hidden = true;
    $('#supervision-thread').hidden = true;
    $('#supervision-empty').hidden = false;
    renderSupervisionUserList('');
  }

  function renderSupervisionUserList(query) {
    const el = $('#supervision-list');
    el.innerHTML = '';
    const q = (query || '').trim().toLowerCase();
    const candidates = state.users.filter(
      (u) => u.displayName.toLowerCase().includes(q) || u.username.toLowerCase().includes(q)
    );
    if (!candidates.length) {
      el.innerHTML = '<div class="list-empty">Nenhum colaborador encontrado.</div>';
      return;
    }
    candidates.forEach((u) => {
      const row = document.createElement('div');
      row.className = 'list-item ripple-host';
      row.dataset.rippleDark = '1';
      row.appendChild(avatarWithPresence(u.displayName, u.color, u.avatarUrl, u.id));
      const body = document.createElement('div');
      body.className = 'list-item-body';
      body.innerHTML = `
        <div class="list-item-top"><span class="list-item-name">${escapeHtml(u.displayName)}</span></div>
        <div class="list-item-preview">@${escapeHtml(u.username)}</div>
      `;
      row.appendChild(body);
      row.addEventListener('click', () => openSupervisionUserDms(u));
      el.appendChild(row);
    });
  }

  async function openSupervisionUserDms(user) {
    state.supervisionMode = 'dms';
    state.supervisionTargetUser = user;
    $('#supervision-search').value = '';
    $('#supervision-sidebar-title').textContent = user.displayName;
    $('#supervision-back-btn').hidden = false;
    $('#supervision-thread').hidden = true;
    $('#supervision-empty').hidden = false;
    const el = $('#supervision-list');
    el.innerHTML = '<div class="list-empty">Carregando...</div>';
    const { conversations } = await api('/api/admin/users/' + user.id + '/dms');
    state.supervisionDms = conversations;
    renderSupervisionDmList('');
  }

  function renderSupervisionDmList(query) {
    const el = $('#supervision-list');
    el.innerHTML = '';
    const q = (query || '').trim().toLowerCase();
    const items = (state.supervisionDms || []).filter((d) => d.contact.displayName.toLowerCase().includes(q));
    if (!items.length) {
      el.innerHTML = '<div class="list-empty">Nenhuma conversa encontrada.</div>';
      return;
    }
    items.forEach((d) => {
      const row = document.createElement('div');
      row.className = 'list-item ripple-host';
      row.dataset.rippleDark = '1';
      row.appendChild(avatarWithPresence(d.contact.displayName, d.contact.color, d.contact.avatarUrl, d.contact.id));
      const body = document.createElement('div');
      body.className = 'list-item-body';
      body.innerHTML = `
        <div class="list-item-top">
          <span class="list-item-name">${escapeHtml(d.contact.displayName)}</span>
          <span class="list-item-time">${fmtTime(d.lastMessageAt)}</span>
        </div>
        <div class="list-item-preview">${escapeHtml(d.lastMessage || 'Nenhuma mensagem ainda')}</div>
      `;
      row.appendChild(body);
      row.addEventListener('click', () => openSupervisionThread(d));
      el.appendChild(row);
    });
  }

  async function openSupervisionThread(d) {
    $('#supervision-empty').hidden = true;
    $('#supervision-thread').hidden = false;
    $('#supervision-thread-avatar').replaceWith(Object.assign(
      avatarEl(d.contact.displayName, d.contact.color),
      { id: 'supervision-thread-avatar' }
    ));
    $('#supervision-thread-title').textContent = state.supervisionTargetUser.displayName + ' ↔ ' + d.contact.displayName;
    const messagesEl = $('#supervision-messages');
    messagesEl.innerHTML = '<div class="list-empty">Carregando...</div>';
    const { messages } = await api('/api/admin/messages/' + encodeURIComponent(d.conversationId));
    messagesEl.innerHTML = '';
    if (!messages.length) {
      messagesEl.innerHTML = '<div class="list-empty">Nenhuma mensagem nessa conversa ainda.</div>';
      return;
    }
    messages.forEach((m) => appendSupervisionMessage(m));
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function appendSupervisionMessage(msg) {
    const messagesEl = $('#supervision-messages');
    const row = document.createElement('div');
    const out = state.supervisionTargetUser && msg.sender.id === state.supervisionTargetUser.id;
    row.className = 'msg-row' + (out ? ' out' : '');
    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble';
    let html = `<div class="msg-sender">${escapeHtml(msg.sender.displayName)}</div>`;
    if (msg.attachment && msg.attachment.type === 'image') {
      html += `<img class="msg-image" src="${window.apiUrl(msg.attachment.url)}" alt="Foto enviada" />`;
      if (msg.text) html += `<div class="msg-caption">${escapeHtml(msg.text)}</div>`;
    } else if (msg.attachment && msg.attachment.type === 'audio') {
      html += `<audio class="msg-audio" controls src="${window.apiUrl(msg.attachment.url)}"></audio>`;
      if (msg.text) html += `<div class="msg-caption">${escapeHtml(msg.text)}</div>`;
    } else {
      html += escapeHtml(msg.text);
    }
    html += `<span class="msg-time">${fmtTime(msg.createdAt)}</span>`;
    bubble.innerHTML = html;
    if (msg.attachment && msg.attachment.type === 'image') {
      bubble.querySelector('.msg-image').addEventListener('click', () => window.open(window.apiUrl(msg.attachment.url), '_blank'));
    }
    row.appendChild(bubble);
    messagesEl.appendChild(row);
  }

  // ---------- painel de informações ----------
  function refreshInfoPanel() {
    if (!state.active) return;
    const isGroup = state.active.type === 'group';
    $('#info-avatar').replaceWith(Object.assign(
      isGroup
        ? avatarWithPresence(state.active.title, '#8a4b2e', null, null, true)
        : avatarWithPresence(state.active.title, state.active.color, state.active.avatarUrl, state.active.userId),
      { id: 'info-avatar' }
    ));
    $('#info-name').textContent = state.active.title;
    $('#info-sub').textContent = isGroup
      ? `Grupo · ${state.active.members.length} membro(s)`
      : (state.onlineUserIds.has(state.active.userId) ? 'Online' : 'Conversa privada');

    const manageWrap = $('#info-manage-wrap');
    const membersSection = $('#info-members-section');
    if (isGroup) {
      const group = state.groups.find((g) => g.id === state.active.conversationId);
      const canManage = !!group && (state.me.role === 'admin' || (group.groupAdmins || []).includes(state.me.id));
      manageWrap.hidden = !canManage;
      if (canManage) $('#info-manage-btn').onclick = () => group && openMembersModal(group);
      membersSection.hidden = false;
      const listEl = $('#info-members-list');
      listEl.innerHTML = '';
      (group ? group.members : []).forEach((m) => {
        const row = document.createElement('div');
        row.className = 'member-row';
        row.appendChild(avatarWithPresence(m.displayName, m.color, m.avatarUrl, m.id));
        const name = document.createElement('span');
        name.className = 'member-name';
        name.textContent = m.displayName + (m.id === state.me.id ? ' (você)' : '');
        row.appendChild(name);
        if (group && (group.groupAdmins || []).includes(m.id)) {
          const badge = document.createElement('span');
          badge.className = 'group-admin-badge';
          badge.textContent = 'Admin do grupo';
          row.appendChild(badge);
        }
        listEl.appendChild(row);
      });
    } else {
      manageWrap.hidden = true;
      membersSection.hidden = true;
    }

    renderMediaGrid();
  }

  function renderMediaGrid() {
    const grid = $('#info-media-grid');
    const emptyMsg = $('#info-media-empty');
    grid.innerHTML = '';
    const images = (state.activeMessages || []).filter((m) => m.attachment && m.attachment.type === 'image');
    if (!images.length) {
      emptyMsg.hidden = false;
      return;
    }
    emptyMsg.hidden = true;
    images.slice().reverse().forEach((m) => {
      const img = document.createElement('img');
      img.src = window.apiUrl(m.attachment.url);
      img.loading = 'lazy';
      img.alt = 'Foto enviada';
      img.addEventListener('click', () => window.open(window.apiUrl(m.attachment.url), '_blank'));
      grid.appendChild(img);
    });
  }

  function showChatShell() {
    $('#chat-empty').hidden = true;
    $('#chat-active').hidden = false;
    $('#typing-indicator').hidden = true;
  }

  // ---------- mensagens ----------
  async function loadMessages(conversationId) {
    const messagesEl = $('#messages');
    messagesEl.innerHTML = '<div class="list-empty">Carregando...</div>';
    const { messages } = await api('/api/messages/' + encodeURIComponent(conversationId));
    messagesEl.innerHTML = '';
    messages.forEach((m) => appendMessage(m, false));
    messagesEl.scrollTop = messagesEl.scrollHeight;
    if (state.active && state.active.conversationId === conversationId) {
      state.activeMessages = messages;
      renderMediaGrid();
    }
  }

  function appendMessage(msg, scroll) {
    if (!state.active || state.active.conversationId !== msg.conversationId) return;
    const messagesEl = $('#messages');
    const row = document.createElement('div');
    const out = msg.sender.id === state.me.id;
    row.className = 'msg-row' + (out ? ' out' : '');
    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble';
    let html = '';
    if (!out && state.active.type === 'group') {
      html += `<div class="msg-sender">${escapeHtml(msg.sender.displayName)}</div>`;
    }
    if (msg.attachment && msg.attachment.type === 'image') {
      html += `<img class="msg-image" src="${window.apiUrl(msg.attachment.url)}" alt="Foto enviada" />`;
      if (msg.text) html += `<div class="msg-caption">${escapeHtml(msg.text)}</div>`;
    } else if (msg.attachment && msg.attachment.type === 'audio') {
      html += `<audio class="msg-audio" controls src="${window.apiUrl(msg.attachment.url)}"></audio>`;
      if (msg.text) html += `<div class="msg-caption">${escapeHtml(msg.text)}</div>`;
    } else {
      html += escapeHtml(msg.text);
    }
    html += `<span class="msg-time">${fmtTime(msg.createdAt)}</span>`;
    bubble.innerHTML = html;
    if (msg.attachment && msg.attachment.type === 'image') {
      bubble.querySelector('.msg-image').addEventListener('click', () => window.open(window.apiUrl(msg.attachment.url), '_blank'));
    }
    row.appendChild(bubble);
    messagesEl.appendChild(row);
    if (scroll !== false) messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  async function sendMessage() {
    const input = $('#composer-input');
    const text = input.value.trim();
    if (!text || !state.active) return;
    input.value = '';
    autoResize(input);
    try {
      await api('/api/messages/' + encodeURIComponent(state.active.conversationId), {
        method: 'POST',
        body: JSON.stringify({ text })
      });
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function sendMedia(file, caption) {
    if (!state.active) return;
    const formData = new FormData();
    formData.append('file', file);
    if (caption) formData.append('caption', caption);
    try {
      const res = await fetch(window.apiUrl('/api/messages/' + encodeURIComponent(state.active.conversationId) + '/media'), {
        method: 'POST',
        credentials: 'include',
        body: formData
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Falha ao enviar arquivo.');
    } catch (err) {
      showToast(err.message, true);
    }
  }

  let expandedGroupId = null; // grupo aberto em Configurações → Grupos

  // ---------- gravação de áudio ----------
  let mediaRecorder = null;
  let recordedChunks = [];
  let recordingTimer = null;
  let recordingSeconds = 0;
  let recordingStream = null;

  async function startRecording() {
    if (!state.active) {
      showToast('Selecione uma conversa antes de gravar um áudio.', true);
      return;
    }
    if (!navigator.mediaDevices || !window.MediaRecorder) {
      showToast('Gravação de áudio não é suportada neste navegador.', true);
      return;
    }
    try {
      recordingStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      showToast('Não foi possível acessar o microfone.', true);
      return;
    }
    recordedChunks = [];
    mediaRecorder = new MediaRecorder(recordingStream);
    mediaRecorder.ondataavailable = (e) => { if (e.data.size > 0) recordedChunks.push(e.data); };
    mediaRecorder.onstop = () => {
      recordingStream.getTracks().forEach((t) => t.stop());
      clearInterval(recordingTimer);
      $('#recording-bar').hidden = true;
      $('#mic-btn').classList.remove('recording');
      if (mediaRecorder.wasCancelled) return;
      const blob = new Blob(recordedChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
      if (blob.size > 0) {
        const file = new File([blob], 'audio.webm', { type: blob.type });
        sendMedia(file);
      }
    };
    mediaRecorder.wasCancelled = false;
    mediaRecorder.start();

    recordingSeconds = 0;
    $('#recording-time').textContent = '0:00';
    $('#recording-bar').hidden = false;
    $('#mic-btn').classList.add('recording');
    recordingTimer = setInterval(() => {
      recordingSeconds += 1;
      const m = Math.floor(recordingSeconds / 60);
      const s = String(recordingSeconds % 60).padStart(2, '0');
      $('#recording-time').textContent = `${m}:${s}`;
    }, 1000);
  }

  function stopRecording(cancel) {
    if (!mediaRecorder || mediaRecorder.state === 'inactive') return;
    mediaRecorder.wasCancelled = !!cancel;
    mediaRecorder.stop();
  }

  function autoResize(el) {
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 120) + 'px';
  }

  // ---------- nova conversa (buscar colaborador) ----------
  function renderNewChatList(query) {
    const el = $('#new-chat-list');
    el.innerHTML = '';
    const q = (query || '').trim().toLowerCase();
    const candidates = state.users.filter(
      (u) => u.displayName.toLowerCase().includes(q) || u.username.toLowerCase().includes(q)
    );
    if (!candidates.length) {
      el.innerHTML = '<div class="list-empty">Nenhum colaborador encontrado.</div>';
      return;
    }
    candidates.forEach((u) => {
      const row = document.createElement('div');
      row.className = 'member-row ripple-host';
      row.dataset.rippleDark = '1';
      row.appendChild(avatarWithPresence(u.displayName, u.color, u.avatarUrl, u.id));
      const name = document.createElement('span');
      name.className = 'member-name';
      name.textContent = u.displayName;
      row.appendChild(name);
      row.addEventListener('click', () => {
        closeModal('new-chat-modal');
        const dm = state.dms.find((d) => d.contact.id === u.id);
        if (dm) {
          const dmsTabBtn = document.querySelector('.rail-btn[data-rail="dms"]');
          if (dmsTabBtn && !dmsTabBtn.classList.contains('active')) dmsTabBtn.click();
          openDm(dm);
        }
      });
      el.appendChild(row);
    });
  }

  // ---------- membros do grupo ----------
  function openMembersModal(group) {
    const isSystemAdmin = state.me.role === 'admin';
    const groupAdmins = group.groupAdmins || [];
    const isGroupAdmin = groupAdmins.includes(state.me.id);
    const canManage = isSystemAdmin || isGroupAdmin;

    $('#members-title').textContent = 'Membros de ' + group.name;
    const list = $('#members-list');
    list.innerHTML = '';
    group.members.forEach((m) => {
      const row = document.createElement('div');
      row.className = 'member-row';
      row.appendChild(avatarWithPresence(m.displayName, m.color, m.avatarUrl, m.id));
      const name = document.createElement('span');
      name.className = 'member-name';
      name.textContent = m.displayName + (m.id === state.me.id ? ' (você)' : '');
      row.appendChild(name);

      if (groupAdmins.includes(m.id)) {
        const badge = document.createElement('span');
        badge.className = 'group-admin-badge';
        badge.textContent = 'Admin do grupo';
        row.appendChild(badge);
      }

      if (isSystemAdmin) {
        const toggle = document.createElement('button');
        toggle.className = 'member-toggle-admin';
        toggle.textContent = groupAdmins.includes(m.id) ? 'Remover admin do grupo' : 'Tornar admin do grupo';
        toggle.onclick = async () => {
          await api(`/api/admin/groups/${group.id}/admins`, {
            method: 'PATCH',
            body: JSON.stringify({ userId: m.id, isGroupAdmin: !groupAdmins.includes(m.id) })
          });
          await loadGroups();
          const fresh = state.groups.find((x) => x.id === group.id);
          if (fresh) openMembersModal(fresh);
        };
        row.appendChild(toggle);
      }

      if (canManage) {
        const rm = document.createElement('button');
        rm.className = 'member-remove';
        rm.textContent = 'Remover';
        rm.onclick = async () => {
          await api(`/api/admin/groups/${group.id}/members/${m.id}`, { method: 'DELETE' });
          await loadGroups();
          const fresh = state.groups.find((x) => x.id === group.id);
          if (fresh) openMembersModal(fresh);
        };
        row.appendChild(rm);
      }
      list.appendChild(row);
    });

    const addBox = $('#members-admin-add');
    if (canManage) {
      addBox.hidden = false;
      const select = $('#members-add-select');
      select.innerHTML = '';
      const memberIds = new Set(group.members.map((m) => m.id));
      const candidates = [state.me, ...state.users].filter((u, idx, arr) => arr.findIndex((x) => x.id === u.id) === idx && !memberIds.has(u.id));
      if (!candidates.length) {
        select.innerHTML = '<option value="">Todos já estão no grupo</option>';
      } else {
        candidates.forEach((u) => {
          const opt = document.createElement('option');
          opt.value = u.id;
          opt.textContent = u.displayName;
          select.appendChild(opt);
        });
      }
      $('#members-add-btn').onclick = async () => {
        const userId = select.value;
        if (!userId) return;
        await api(`/api/admin/groups/${group.id}/members`, { method: 'POST', body: JSON.stringify({ userId }) });
        await loadGroups();
        const fresh = state.groups.find((x) => x.id === group.id);
        if (fresh) openMembersModal(fresh);
      };
    } else {
      addBox.hidden = true;
    }

    openModal('members-modal');
  }

  // ---------- modais genéricos ----------
  function openModal(id) { $('#' + id).hidden = false; }
  function closeModal(id) { $('#' + id).hidden = true; }

  // ---------- painel de administração / configurações ----------
  const ADMIN_PANELS = { users: '#admin-users', 'create-user': '#admin-create-user', groups: '#admin-groups' };

  function activateAdminTab(key) {
    let activeBtn = null;
    $$('.admin-tabs .tab[data-admin-tab]').forEach((b) => {
      const isActive = b.dataset.adminTab === key;
      b.classList.toggle('active', isActive);
      if (isActive) activeBtn = b;
    });
    Object.entries(ADMIN_PANELS).forEach(([k, sel]) => {
      $(sel).hidden = k !== key;
    });
    if (activeBtn) slideAdminTabIndicator(activeBtn);
  }

  function slideAdminTabIndicator(btn) {
    const indicator = $('#admin-tab-indicator');
    const container = btn.parentElement;
    const containerRect = container.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    indicator.style.width = btnRect.width + 'px';
    indicator.style.transform = `translateX(${btnRect.left - containerRect.left}px)`;
  }

  async function openAdminPanel() {
    openModal('admin-modal');
    activateAdminTab('users');
    await refreshAdminUsers();
    await refreshAdminGroups();
  }

  async function refreshAdminUsers() {
    const { users } = await api('/api/admin/users');
    state.adminUsers = users;
    const tbody = $('#users-table tbody');
    tbody.innerHTML = '';
    users.forEach((u) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${escapeHtml(u.displayName)}</td>
        <td>${escapeHtml(u.username)}</td>
        <td>${u.role === 'admin' ? 'Administrador' : 'Colaborador'}</td>
      `;
      const actionsTd = document.createElement('td');
      actionsTd.className = 'row-actions';

      const editBtn = document.createElement('button');
      editBtn.textContent = 'Dados cadastrais';
      editBtn.onclick = () => openEditUserModal(u);
      actionsTd.appendChild(editBtn);

      const resetBtn = document.createElement('button');
      resetBtn.textContent = 'Redefinir senha';
      resetBtn.onclick = async () => {
        const pwd = await customPrompt('Nova senha temporária para ' + u.displayName + ':', { minlength: 6 });
        if (!pwd) return;
        try {
          await api('/api/admin/users/' + u.id, { method: 'PATCH', body: JSON.stringify({ password: pwd }) });
          showToast('Senha redefinida.');
        } catch (e) { showToast(e.message, true); }
      };
      actionsTd.appendChild(resetBtn);

      if (u.id !== state.me.id) {
        const roleBtn = document.createElement('button');
        roleBtn.textContent = u.role === 'admin' ? 'Tornar colaborador' : 'Tornar admin';
        roleBtn.onclick = async () => {
          const newRole = u.role === 'admin' ? 'user' : 'admin';
          await api('/api/admin/users/' + u.id, { method: 'PATCH', body: JSON.stringify({ role: newRole }) });
          await refreshAdminUsers();
        };
        actionsTd.appendChild(roleBtn);

        const delBtn = document.createElement('button');
        delBtn.textContent = 'Remover';
        delBtn.className = 'danger';
        delBtn.onclick = async () => {
          const ok = await customConfirm('Remover ' + u.displayName + '? Essa ação não pode ser desfeita.');
          if (!ok) return;
          await api('/api/admin/users/' + u.id, { method: 'DELETE' });
          await refreshAdminUsers();
          await Promise.all([loadDms(), loadGroups(), loadUsers()]);
        };
        actionsTd.appendChild(delBtn);
      }
      tr.appendChild(actionsTd);
      tbody.appendChild(tr);
    });
  }

  // ---------- dados cadastrais do colaborador ----------
  function openEditUserModal(u) {
    $('#eu-name-label').textContent = u.displayName;
    $('#eu-email').value = u.email || '';
    $('#eu-phone').value = u.phone || '';
    $('#eu-cpf').value = u.cpf || '';
    $('#eu-birthdate').value = u.birthDate || '';
    $('#eu-sector').value = u.sector || '';
    $('#eu-error').textContent = '';
    $('#edit-user-form').dataset.userId = u.id;
    openModal('edit-user-modal');
  }

  async function refreshAdminGroups() {
    const { groups } = await api('/api/groups');
    const { users } = await api('/api/users');
    const allUsers = [state.me, ...users];

    // checkboxes para criação de grupo
    const ngMembers = $('#ng-members');
    ngMembers.innerHTML = '';
    allUsers.forEach((u) => {
      const label = document.createElement('label');
      label.innerHTML = `<input type="checkbox" value="${u.id}" /> ${escapeHtml(u.displayName)}`;
      ngMembers.appendChild(label);
    });

    const listEl = $('#admin-groups-list');
    listEl.innerHTML = '';
    groups.forEach((g) => {
      const card = document.createElement('div');
      card.className = 'admin-group-card';

      // ---- cabeçalho: só o nome + contagem de membros, clicável ----
      const top = document.createElement('button');
      top.type = 'button';
      top.className = 'admin-group-card-top ripple-host';
      top.dataset.rippleDark = '1';
      top.innerHTML = `
        <span class="admin-group-card-heading">
          <strong>${escapeHtml(g.name)}</strong>
          <span class="admin-group-card-count">${g.members.length} membro(s)</span>
        </span>
        <svg class="admin-group-card-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
      `;
      card.appendChild(top);

      // ---- detalhe: membros + adicionar, só aparece ao clicar no grupo ----
      const detail = document.createElement('div');
      detail.className = 'admin-group-card-detail';
      detail.hidden = expandedGroupId !== g.id;

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'ghost-btn';
      delBtn.textContent = 'Excluir grupo';
      delBtn.onclick = async (e) => {
        e.stopPropagation();
        const ok = await customConfirm('Excluir o grupo "' + g.name + '"? As mensagens serão apagadas.');
        if (!ok) return;
        await api('/api/admin/groups/' + g.id, { method: 'DELETE' });
        if (expandedGroupId === g.id) expandedGroupId = null;
        await Promise.all([loadGroups(), refreshAdminGroups()]);
      };

      const membersWrap = document.createElement('div');
      membersWrap.className = 'admin-group-card-members';
      if (!g.members.length) {
        membersWrap.innerHTML = '<span class="admin-group-card-empty">Nenhum membro ainda.</span>';
      }
      g.members.forEach((m) => {
        const chip = document.createElement('span');
        chip.className = 'chip';
        chip.innerHTML = `${escapeHtml(m.displayName)} `;
        const rm = document.createElement('button');
        rm.textContent = '×';
        rm.onclick = async () => {
          await api(`/api/admin/groups/${g.id}/members/${m.id}`, { method: 'DELETE' });
          await Promise.all([loadGroups(), refreshAdminGroups()]);
        };
        chip.appendChild(rm);
        membersWrap.appendChild(chip);
      });
      detail.appendChild(membersWrap);

      const addWrap = document.createElement('div');
      addWrap.className = 'members-add';
      const memberIds = new Set(g.members.map((m) => m.id));
      const candidates = allUsers.filter((u) => !memberIds.has(u.id));
      const inlineRow = document.createElement('div');
      inlineRow.className = 'inline-row';
      const select = document.createElement('select');
      if (!candidates.length) {
        select.innerHTML = '<option value="">Todos já estão no grupo</option>';
        select.disabled = true;
      } else {
        candidates.forEach((u) => {
          const opt = document.createElement('option');
          opt.value = u.id;
          opt.textContent = u.displayName;
          select.appendChild(opt);
        });
      }
      inlineRow.appendChild(select);
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'primary-btn';
      addBtn.textContent = 'Adicionar';
      addBtn.disabled = !candidates.length;
      addBtn.onclick = async () => {
        const userId = select.value;
        if (!userId) return;
        await api(`/api/admin/groups/${g.id}/members`, { method: 'POST', body: JSON.stringify({ userId }) });
        await Promise.all([loadGroups(), refreshAdminGroups()]);
      };
      inlineRow.appendChild(addBtn);
      addWrap.appendChild(inlineRow);
      detail.appendChild(addWrap);
      detail.appendChild(delBtn);

      card.appendChild(detail);
      card.classList.toggle('expanded', expandedGroupId === g.id);

      top.addEventListener('click', () => {
        expandedGroupId = expandedGroupId === g.id ? null : g.id;
        refreshAdminGroups();
      });

      listEl.appendChild(card);
    });
  }

  // ---------- wiring ----------
  function wireGlobalUI() {
    $$('.rail-btn[data-rail]').forEach((btn) => {
      btn.addEventListener('click', () => setRailTab(btn.dataset.rail));
    });

    $$('.filter-chip[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => setDmFilter(btn.dataset.filter));
    });

    $('#info-toggle-btn').addEventListener('click', () => {
      $('#info-panel').hidden = !$('#info-panel').hidden;
    });
    $('#info-close-btn').addEventListener('click', () => {
      $('#info-panel').hidden = true;
    });

    $('#new-chat-btn').addEventListener('click', () => {
      $('#new-chat-search').value = '';
      renderNewChatList('');
      openModal('new-chat-modal');
      setTimeout(() => $('#new-chat-search').focus(), 50);
    });
    $('#new-chat-search').addEventListener('input', (e) => renderNewChatList(e.target.value));

    $('#supervision-back-btn').addEventListener('click', () => openSupervisionView());
    $('#supervision-search').addEventListener('input', (e) => {
      if (state.supervisionMode === 'users') renderSupervisionUserList(e.target.value);
      else renderSupervisionDmList(e.target.value);
    });

    $('#search-input').addEventListener('input', (e) => {
      state.search = e.target.value;
      renderDmList();
      renderGroupList();
    });

    $('#composer').addEventListener('submit', (e) => {
      e.preventDefault();
      sendMessage();
    });
    const input = $('#composer-input');
    input.addEventListener('input', () => {
      autoResize(input);
      if (state.active) state.socket.emit('typing', { conversationId: state.active.conversationId });
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendMessage();
      }
    });

    $('#attach-btn').addEventListener('click', () => {
      if (!state.active) { showToast('Selecione uma conversa primeiro.', true); return; }
      $('#photo-input').click();
    });
    $('#camera-btn').addEventListener('click', () => {
      if (!state.active) { showToast('Selecione uma conversa primeiro.', true); return; }
      $('#camera-input').click();
    });
    $('#photo-input').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) sendMedia(file);
      e.target.value = '';
    });
    $('#camera-input').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) sendMedia(file);
      e.target.value = '';
    });

    $('#mic-btn').addEventListener('click', () => {
      if (mediaRecorder && mediaRecorder.state === 'recording') {
        stopRecording(false);
      } else {
        startRecording();
      }
    });
    $('#recording-stop').addEventListener('click', () => stopRecording(false));
    $('#recording-cancel').addEventListener('click', () => stopRecording(true));

    $('#user-chip').addEventListener('click', () => {
      $('#user-menu').hidden = !$('#user-menu').hidden;
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#user-chip') && !e.target.closest('#user-menu')) $('#user-menu').hidden = true;
    });

    $('#logout-btn').addEventListener('click', async () => {
      await api('/api/logout', { method: 'POST' });
      window.location.replace('/login.html');
    });

    $('#change-password-btn').addEventListener('click', () => {
      $('#user-menu').hidden = true;
      $('#pwd-error').textContent = '';
      $('#password-form').reset();
      openModal('password-modal');
    });

    $('#change-avatar-btn').addEventListener('click', () => {
      $('#user-menu').hidden = true;
      $('#avatar-input').click();
    });
    $('#avatar-input').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const form = new FormData();
      form.append('file', file);
      try {
        const res = await fetch(window.apiUrl('/api/me/avatar'), { method: 'POST', credentials: 'include', body: form });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Falha ao enviar a foto.');
        state.me = data.user;
        refreshMyAvatar();
        showToast('Foto de perfil atualizada.');
      } catch (err) {
        showToast(err.message, true);
      }
    });
    $('#remove-avatar-btn').addEventListener('click', async () => {
      $('#user-menu').hidden = true;
      try {
        const data = await api('/api/me/avatar', { method: 'DELETE' });
        state.me = data.user;
        refreshMyAvatar();
        showToast('Foto de perfil removida.');
      } catch (err) {
        showToast(err.message, true);
      }
    });

    $('#password-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const currentPassword = $('#pwd-current').value;
      const newPassword = $('#pwd-new').value;
      try {
        await api('/api/me/password', { method: 'PATCH', body: JSON.stringify({ currentPassword, newPassword }) });
        closeModal('password-modal');
        showToast('Senha alterada com sucesso.');
      } catch (err) {
        $('#pwd-error').textContent = err.message;
      }
    });

    $$('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.close));
    });
    $$('.modal-overlay').forEach((overlay) => {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) overlay.hidden = true;
      });
    });

    $('#admin-btn').addEventListener('click', openAdminPanel);

    $$('.admin-tabs .tab[data-admin-tab]').forEach((btn) => {
      btn.addEventListener('click', () => activateAdminTab(btn.dataset.adminTab));
    });
    window.addEventListener('resize', () => {
      if (!$('#admin-modal').hidden) {
        const activeBtn = document.querySelector('.admin-tabs .tab.active');
        if (activeBtn) slideAdminTabIndicator(activeBtn);
      }
    });

    $('#new-user-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('#nu-error').textContent = '';
      try {
        await api('/api/admin/users', {
          method: 'POST',
          body: JSON.stringify({
            username: $('#nu-username').value.trim(),
            displayName: $('#nu-displayname').value.trim(),
            password: $('#nu-password').value,
            role: $('#nu-role').value,
            email: $('#nu-email').value.trim(),
            phone: $('#nu-phone').value.trim(),
            cpf: $('#nu-cpf').value.trim(),
            birthDate: $('#nu-birthdate').value,
            sector: $('#nu-sector').value.trim()
          })
        });
        $('#new-user-form').reset();
        await refreshAdminUsers();
        await refreshAdminGroups();
        await loadUsers();
        activateAdminTab('users');
        showToast('Colaborador cadastrado.');
      } catch (err) {
        $('#nu-error').textContent = err.message;
      }
    });

    $('#edit-user-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('#eu-error').textContent = '';
      const userId = e.target.dataset.userId;
      try {
        await api('/api/admin/users/' + userId, {
          method: 'PATCH',
          body: JSON.stringify({
            email: $('#eu-email').value.trim(),
            phone: $('#eu-phone').value.trim(),
            cpf: $('#eu-cpf').value.trim(),
            birthDate: $('#eu-birthdate').value,
            sector: $('#eu-sector').value.trim()
          })
        });
        closeModal('edit-user-modal');
        await refreshAdminUsers();
        showToast('Dados cadastrais salvos.');
      } catch (err) {
        $('#eu-error').textContent = err.message;
      }
    });

    $('#new-group-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('#ng-error').textContent = '';
      const memberIds = $$('#ng-members input:checked').map((c) => c.value);
      try {
        await api('/api/admin/groups', {
          method: 'POST',
          body: JSON.stringify({
            name: $('#ng-name').value.trim(),
            description: $('#ng-description').value.trim(),
            memberIds
          })
        });
        $('#new-group-form').reset();
        await loadGroups();
        await refreshAdminGroups();
      } catch (err) {
        $('#ng-error').textContent = err.message;
      }
    });
  }

  boot();
})();
