import '@fontsource/figtree/latin-400.css';
import '@fontsource/figtree/latin-500.css';
import '@fontsource/figtree/latin-600.css';
import '@fontsource/figtree/latin-700.css';
import './style.css';

import { createConnection } from './lib/connection.js';
import { avatarHue, buildTimeline, initials, mentions, timeLabel, tokenize, typingText } from './lib/text.js';

const $ = (s) => document.querySelector(s);
const PREFS_KEY = 'realtime-chat:prefs:v1';

const state = {
  rooms: [],
  me: null,
  room: null,
  users: [],
  items: [], // mensagens e eventos da sala atual
  pending: new Map(), // clientMsgId → { text, at, failed }
  typing: [],
  status: 'connecting',
  unread: 0,
  joined: false,
};

function prefs() {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}');
  } catch {
    return {};
  }
}
function savePrefs(p) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* sem armazenamento: só não lembra */
  }
}

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style') el.setAttribute('style', v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c);
  return el;
}

const newId = () => globalThis.crypto?.randomUUID?.() ?? `c${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;

// ------------------------------------------------------------------ conexão

const wsUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
const conn = createConnection({
  url: wsUrl,
  onStatus(status, info) {
    state.status = status;
    renderStatus(info);
  },
  onMessage: handle,
});

function handle(msg) {
  switch (msg.type) {
    case 'hello':
    case 'rooms':
      state.rooms = msg.rooms;
      renderRooms();
      renderGateRooms();
      break;
    case 'welcome': {
      const switched = state.room !== msg.room;
      state.me = msg.you;
      state.room = msg.room;
      state.users = msg.users;
      state.typing = msg.typing.filter((n) => n !== msg.you);
      if (switched) {
        state.items = msg.history.map((m) => ({ ...m, kind: 'message' }));
        state.pending.clear();
      } else {
        // reconectou: junta o histórico do servidor com o que já estava na tela
        const known = new Set(state.items.filter((i) => i.id).map((i) => i.id));
        for (const m of msg.history) if (!known.has(m.id)) state.items.push({ ...m, kind: 'message' });
        // reenvia o que não teve confirmação (o servidor ignora repetidos)
        for (const [cid, p] of state.pending) if (!p.failed) conn.sendMessage(p.text, cid);
      }
      state.joined = true;
      savePrefs({ name: msg.you, room: msg.room });
      showApp();
      renderAll({ scroll: true });
      break;
    }
    case 'message': {
      const m = msg.message;
      if (m.clientMsgId && m.author === state.me) state.pending.delete(m.clientMsgId);
      state.items.push({ ...m, kind: 'message' });
      const atBottom = isAtBottom();
      renderMessages({ scroll: atBottom || m.author === state.me });
      if (!atBottom && m.author !== state.me) $('#new-below').hidden = false;
      if (document.hidden && m.author !== state.me) {
        state.unread++;
        if (mentions(m.text, state.me)) state.unreadMention = true;
        renderTitle();
      }
      break;
    }
    case 'ack':
      state.pending.delete(msg.clientMsgId);
      renderMessages();
      break;
    case 'presence':
      state.users = msg.users;
      if (msg.event && msg.event.name !== state.me) state.items.push({ kind: 'event', action: msg.event.kind, name: msg.event.name, at: msg.event.at });
      renderPeople();
      renderMessages({ scroll: isAtBottom() });
      break;
    case 'typing':
      state.typing = msg.names.filter((n) => n !== state.me);
      $('#typing').textContent = typingText(state.typing);
      break;
    case 'error':
      handleError(msg);
      break;
    default:
  }
}

function handleError(msg) {
  if (['invalid-name', 'name-taken', 'invalid-room'].includes(msg.code)) {
    if (!state.joined) {
      showGate();
      $('#name-error').textContent = msg.message;
      $('#name').setAttribute('aria-invalid', 'true');
      $('#name').focus();
      $('#join-btn').disabled = false;
    } else showBanner(msg.message);
    return;
  }
  if (msg.clientMsgId && state.pending.has(msg.clientMsgId)) {
    state.pending.get(msg.clientMsgId).failed = msg.message;
    renderMessages();
    return;
  }
  showBanner(msg.message);
}

// ------------------------------------------------------------------ entrada

function renderGateRooms() {
  const current = document.querySelector('input[name="room"]:checked')?.value ?? prefs().room ?? 'geral';
  $('#room-options').replaceChildren(
    ...state.rooms.map((r) =>
      h(
        'label',
        { class: 'room-option' },
        h('input', { type: 'radio', name: 'room', value: r.id, checked: r.id === current || null }),
        h('span', {}, h('strong', { text: `#${r.label}` }), h('small', { text: `${r.topic} · ${r.count} ${r.count === 1 ? 'pessoa' : 'pessoas'}` })),
      ),
    ),
  );
}

$('#join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('#name').value.trim();
  const room = document.querySelector('input[name="room"]:checked')?.value ?? 'geral';
  if (name.length < 2) {
    $('#name-error').textContent = 'O apelido precisa de pelo menos 2 caracteres.';
    $('#name').setAttribute('aria-invalid', 'true');
    return;
  }
  $('#name-error').textContent = '';
  $('#name').removeAttribute('aria-invalid');
  $('#join-btn').disabled = true;
  conn.join(name, room);
});

function showGate() {
  $('#gate').hidden = false;
  $('#app').hidden = true;
}
function showApp() {
  $('#gate').hidden = true;
  $('#app').hidden = false;
  $('#join-btn').disabled = false;
}

// ------------------------------------------------------------------ mensagens

const list = $('#messages');
const isAtBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 80;

function richText(text) {
  return tokenize(text).map((t) => {
    if (t.type === 'link') return h('a', { href: t.href, target: '_blank', rel: 'noopener noreferrer nofollow', text: t.value });
    if (t.type === 'code') return h('code', { text: t.value });
    if (t.type === 'mention') return h('span', { class: `mention${mentions(t.value, state.me) ? ' mention--me' : ''}`, text: t.value });
    return t.value;
  });
}

function avatar(name) {
  return h('span', { class: 'avatar', style: `--hue:${avatarHue(name)}`, 'aria-hidden': 'true', text: initials(name) });
}

function messageNode(item) {
  const mine = item.author === state.me;
  const mentioned = !mine && mentions(item.text, state.me);
  const pending = item.pending;
  return h(
    'li',
    { class: ['msg', mine && 'msg--mine', item.grouped && 'msg--grouped', mentioned && 'msg--mention', pending && 'msg--pending', item.failed && 'msg--failed'].filter(Boolean).join(' ') },
    item.grouped ? h('span', { class: 'avatar-space' }) : avatar(item.author),
    h(
      'div',
      { class: 'msg__body' },
      item.grouped ? null : h('p', { class: 'msg__meta' }, h('strong', { text: mine ? `${item.author} (você)` : item.author }), h('time', { datetime: new Date(item.at).toISOString(), text: timeLabel(item.at) })),
      h('p', { class: 'msg__text' }, richText(item.text)),
      pending ? h('p', { class: 'msg__state', text: item.failed ? `Não enviada: ${item.failed}` : state.status === 'online' ? 'enviando…' : 'na fila — será enviada ao reconectar' }) : null,
      item.failed
        ? h(
            'button',
            {
              type: 'button',
              class: 'link-btn',
              onclick: () => {
                const p = state.pending.get(item.clientMsgId);
                p.failed = null;
                conn.sendMessage(p.text, item.clientMsgId);
                renderMessages();
              },
            },
            'Tentar de novo',
          )
        : null,
    ),
  );
}

function renderMessages({ scroll = false } = {}) {
  const pendingItems = [...state.pending].map(([cid, p]) => ({ kind: 'message', author: state.me, text: p.text, at: p.at, clientMsgId: cid, pending: true, failed: p.failed }));
  const timeline = buildTimeline([...state.items, ...pendingItems]);
  list.replaceChildren(
    ...(timeline.length
      ? timeline.map((item) => {
          if (item.kind === 'day') return h('li', { class: 'day', role: 'separator' }, h('span', { text: item.label }));
          if (item.kind === 'event') return h('li', { class: 'event', text: `${item.name} ${item.action === 'join' ? 'entrou na sala' : 'saiu da sala'} · ${timeLabel(item.at)}` });
          return messageNode(item);
        })
      : [h('li', { class: 'empty' }, h('strong', { text: `Bem-vindo à #${state.room}` }), h('span', { text: 'Ninguém escreveu ainda. Que tal começar?' }))]),
  );
  if (scroll) {
    list.scrollTop = list.scrollHeight;
    $('#new-below').hidden = true;
  }
}

list.addEventListener('scroll', () => {
  if (isAtBottom()) $('#new-below').hidden = true;
});
$('#new-below').addEventListener('click', () => {
  list.scrollTop = list.scrollHeight;
  $('#new-below').hidden = true;
});

// ------------------------------------------------------------------ barra lateral

function renderRooms() {
  $('#rooms').replaceChildren(
    ...state.rooms.map((r) =>
      h(
        'li',
        {},
        h(
          'button',
          {
            type: 'button',
            class: 'room-btn',
            'aria-current': r.id === state.room ? 'page' : null,
            onclick: () => {
              if (r.id === state.room) return;
              conn.join(state.me, r.id);
              closeMenu();
            },
          },
          h('span', { text: `# ${r.label}` }),
          h('span', { class: 'count', text: String(r.count) }),
        ),
      ),
    ),
  );
  const room = state.rooms.find((r) => r.id === state.room);
  if (room) {
    $('#room-title').textContent = `# ${room.label}`;
    $('#room-topic').textContent = room.topic;
  }
}

function renderPeople() {
  $('#user-count').textContent = String(state.users.length);
  $('#people').replaceChildren(
    ...state.users.map((name) => h('li', { class: 'person' }, avatar(name), h('span', { text: name === state.me ? `${name} (você)` : name }), h('span', { class: 'online', 'aria-label': 'online' }))),
  );
  $('#me').replaceChildren(
    avatar(state.me),
    h('span', {}, h('strong', { text: state.me }), h('small', { text: 'Trocar apelido' })),
  );
  $('#me').onclick = () => {
    state.joined = false;
    $('#name').value = state.me;
    showGate();
    $('#name').focus();
  };
}

function renderStatus(info) {
  const el = $('#conn');
  const text = { connecting: 'conectando…', online: 'conectado', offline: 'sem conexão' }[state.status];
  el.textContent = text;
  el.dataset.state = state.status;
  $('#gate-status').textContent =
    state.status === 'online' ? 'Conectado ao servidor.' : state.status === 'offline' ? `Sem conexão. Tentando de novo em ${Math.ceil((info?.retryInMs ?? 0) / 1000)} s…` : 'Conectando ao servidor…';
  if (state.status === 'offline' && state.joined) {
    showBanner(`Conexão perdida. Tentando de novo em ${Math.ceil((info?.retryInMs ?? 0) / 1000)} s — o que você escrever fica na fila.`, { retry: true });
  } else if (state.status === 'online') hideBanner();
  if (state.joined) renderMessages();
}

let bannerTimer;
function showBanner(text, { retry = false } = {}) {
  const banner = $('#banner');
  banner.replaceChildren(h('span', { text }), retry ? h('button', { type: 'button', class: 'link-btn', onclick: () => conn.retryNow(), text: 'Tentar agora' }) : null);
  banner.hidden = false;
  clearTimeout(bannerTimer);
  if (!retry) bannerTimer = setTimeout(hideBanner, 5000);
}
function hideBanner() {
  $('#banner').hidden = true;
}

function renderTitle() {
  document.title = state.unread ? `(${state.unread}${state.unreadMention ? ' @' : ''}) #${state.room} — Prosa` : `#${state.room} — Prosa`;
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    state.unread = 0;
    state.unreadMention = false;
    renderTitle();
  }
});

function renderAll(opts) {
  renderRooms();
  renderPeople();
  renderMessages(opts);
  renderTitle();
  $('#typing').textContent = typingText(state.typing);
}

// ------------------------------------------------------------------ escrever

const textarea = $('#text');
let typingSent = false;
let typingTimer;

function autosize() {
  textarea.style.height = 'auto';
  textarea.style.height = `${Math.min(textarea.scrollHeight, 160)}px`;
}

textarea.addEventListener('input', () => {
  autosize();
  const len = textarea.value.length;
  $('#counter').textContent = len > 800 ? `${len}/1000` : '';
  if (textarea.value.trim() && !typingSent) {
    typingSent = true;
    conn.sendTyping(true);
  }
  clearTimeout(typingTimer);
  typingTimer = setTimeout(stopTyping, 2500);
});

function stopTyping() {
  if (!typingSent) return;
  typingSent = false;
  conn.sendTyping(false);
}

textarea.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $('#composer').requestSubmit();
  }
});

$('#composer').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = textarea.value.trim();
  if (!text) return;
  const cid = newId();
  state.pending.set(cid, { text, at: Date.now(), failed: null });
  conn.sendMessage(text, cid);
  textarea.value = '';
  autosize();
  $('#counter').textContent = '';
  typingSent = false; // a mensagem já encerra o "digitando" no servidor
  clearTimeout(typingTimer);
  renderMessages({ scroll: true });
});

// ------------------------------------------------------------------ menu no celular

function closeMenu() {
  document.body.classList.remove('menu-open');
  $('#menu-btn').setAttribute('aria-expanded', 'false');
}
$('#menu-btn').addEventListener('click', () => {
  const open = !document.body.classList.contains('menu-open');
  document.body.classList.toggle('menu-open', open);
  $('#menu-btn').setAttribute('aria-expanded', String(open));
});
document.addEventListener('keydown', (e) => e.key === 'Escape' && closeMenu());
// toque fora do menu (na conversa escurecida) fecha
document.querySelector('.chat').addEventListener('click', (e) => {
  if (document.body.classList.contains('menu-open') && !e.target.closest('#menu-btn')) closeMenu();
});

// ------------------------------------------------------------------ início

const saved = prefs();
if (saved.name) $('#name').value = saved.name;
$('#name').focus();
