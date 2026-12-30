// Regras do chat, sem rede: salas, apelidos, mensagens, "digitando…", histórico e limite de envio.
// O servidor WebSocket só traduz mensagens de/para este módulo, o que deixa tudo testável.

export const ROOMS = [
  { id: 'geral', label: 'geral', topic: 'Conversa livre' },
  { id: 'dev', label: 'dev', topic: 'Código, bugs e ferramentas' },
  { id: 'off-topic', label: 'off-topic', topic: 'Jogos, livros, séries' },
];

export const LIMITS = {
  nameMin: 2,
  nameMax: 24,
  textMax: 1000,
  history: 100,
  burst: 5, // mensagens seguidas permitidas…
  refillMs: 1000, // …e uma nova a cada segundo
  typingMs: 4000,
  clientIdMax: 64,
};

/** Apelido: letras (com acento), números, espaço, _ e -. */
export function validateName(raw) {
  const name = String(raw ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  if (name.length < LIMITS.nameMin) return { error: `O apelido precisa de pelo menos ${LIMITS.nameMin} caracteres.` };
  if (name.length > LIMITS.nameMax) return { error: `Use até ${LIMITS.nameMax} caracteres no apelido.` };
  if (!/^[\p{L}\p{N}_\- ]+$/u.test(name)) return { error: 'Use só letras, números, espaço, _ e -.' };
  return { name };
}

/** Texto: sem caracteres de controle (exceto quebra de linha), no máximo 1000. */
export function validateText(raw) {
  if (typeof raw !== 'string') return { error: 'Mensagem inválida.' };
  // eslint-disable-next-line no-control-regex
  const text = raw.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return { error: 'Mensagem vazia.' };
  if (text.length > LIMITS.textMax) return { error: `A mensagem passou de ${LIMITS.textMax} caracteres.` };
  return { text };
}

export const sameName = (a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' }) === 0;

/** Balde de fichas: permite rajadas curtas, mas não enxurrada. */
export function createRateLimiter({ burst = LIMITS.burst, refillMs = LIMITS.refillMs, now = Date.now } = {}) {
  let tokens = burst;
  let last = now();
  return {
    take() {
      const t = now();
      tokens = Math.min(burst, tokens + (t - last) / refillMs);
      last = t;
      if (tokens < 1) return { ok: false, retryMs: Math.ceil((1 - tokens) * refillMs) };
      tokens -= 1;
      return { ok: true };
    },
  };
}

/**
 * @param {{ now?: () => number, newId?: () => string }} options
 * Cada chamada devolve uma lista de envios: { to: 'client' | 'room', clientId?, room?, except?, payload }.
 */
export function createHub({ now = Date.now, newId = () => Math.random().toString(36).slice(2, 12) } = {}) {
  const clients = new Map(); // id → { name, room, limiter, typingUntil, seen: Set }
  const history = new Map(ROOMS.map((r) => [r.id, []]));

  const inRoom = (room) => [...clients.values()].filter((c) => c.room === room && c.name);
  const users = (room) => inRoom(room).map((c) => c.name).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const roomList = () => ROOMS.map((r) => ({ ...r, count: inRoom(r.id).length }));
  const typingNames = (room) => inRoom(room).filter((c) => c.typingUntil > now()).map((c) => c.name);
  const error = (clientId, code, message, extra = {}) => [{ to: 'client', clientId, payload: { type: 'error', code, message, ...extra } }];
  const broadcastRooms = () => [...clients.keys()].map((id) => ({ to: 'client', clientId: id, payload: { type: 'rooms', rooms: roomList() } }));

  function leaveRoom(clientId) {
    const c = clients.get(clientId);
    if (!c?.room) return [];
    const room = c.room;
    const name = c.name;
    c.room = null;
    c.typingUntil = 0;
    return [
      { to: 'room', room, payload: { type: 'presence', users: users(room), event: { kind: 'leave', name, at: now() } } },
      { to: 'room', room, payload: { type: 'typing', names: typingNames(room) } },
    ];
  }

  return {
    connect(clientId) {
      clients.set(clientId, { name: null, room: null, limiter: createRateLimiter({ now }), typingUntil: 0, seen: new Set() });
      return [{ to: 'client', clientId, payload: { type: 'hello', rooms: roomList(), limits: { textMax: LIMITS.textMax, nameMax: LIMITS.nameMax } } }];
    },

    disconnect(clientId) {
      const out = leaveRoom(clientId);
      clients.delete(clientId);
      return [...out, ...broadcastRooms()];
    },

    join(clientId, { name: rawName, room }) {
      const c = clients.get(clientId);
      if (!c) return [];
      const { name, error: nameError } = validateName(rawName);
      if (nameError) return error(clientId, 'invalid-name', nameError);
      if (!ROOMS.some((r) => r.id === room)) return error(clientId, 'invalid-room', 'Sala inexistente.');
      const taken = inRoom(room).some((other) => other !== c && sameName(other.name, name));
      if (taken) return error(clientId, 'name-taken', `“${name}” já está nesta sala. Escolha outro apelido.`);

      const out = c.room && c.room !== room ? leaveRoom(clientId) : [];
      const rejoin = c.room === room;
      c.name = name;
      c.room = room;
      out.push({ to: 'client', clientId, payload: { type: 'welcome', you: name, room, users: users(room), history: history.get(room), typing: typingNames(room) } });
      if (!rejoin) out.push({ to: 'room', room, except: clientId, payload: { type: 'presence', users: users(room), event: { kind: 'join', name, at: now() } } });
      return [...out, ...broadcastRooms()];
    },

    message(clientId, { text: rawText, clientMsgId }) {
      const c = clients.get(clientId);
      if (!c?.room) return error(clientId, 'not-joined', 'Entre em uma sala antes de enviar.');
      const { text, error: textError } = validateText(rawText);
      if (textError) return error(clientId, 'invalid-text', textError, { clientMsgId });
      const cid = typeof clientMsgId === 'string' ? clientMsgId.slice(0, LIMITS.clientIdMax) : null;
      // reenvio depois de reconectar: a mensagem já chegou, só confirma
      if (cid && c.seen.has(`${c.room}:${cid}`)) return [{ to: 'client', clientId, payload: { type: 'ack', clientMsgId: cid, duplicate: true } }];
      const rate = c.limiter.take();
      if (!rate.ok) return error(clientId, 'rate-limited', 'Calma! Muitas mensagens seguidas.', { clientMsgId: cid, retryMs: rate.retryMs });

      if (cid) {
        c.seen.add(`${c.room}:${cid}`);
        if (c.seen.size > 200) c.seen.delete(c.seen.values().next().value);
      }
      const message = { id: newId(), room: c.room, author: c.name, text, at: now(), clientMsgId: cid };
      const list = history.get(c.room);
      list.push(message);
      if (list.length > LIMITS.history) list.shift();
      const wasTyping = c.typingUntil > now();
      c.typingUntil = 0;
      const out = [{ to: 'room', room: c.room, payload: { type: 'message', message } }];
      if (wasTyping) out.push({ to: 'room', room: c.room, payload: { type: 'typing', names: typingNames(c.room) } });
      return out;
    },

    typing(clientId, { active }) {
      const c = clients.get(clientId);
      if (!c?.room) return [];
      const was = c.typingUntil > now();
      c.typingUntil = active ? now() + LIMITS.typingMs : 0;
      if (was === Boolean(active)) return [];
      return [{ to: 'room', room: c.room, except: clientId, payload: { type: 'typing', names: typingNames(c.room) } }];
    },

    /** Chamado periodicamente: expira "digitando…" de quem parou sem avisar. */
    sweep() {
      const out = [];
      for (const room of ROOMS) {
        const expired = inRoom(room.id).filter((c) => c.typingUntil && c.typingUntil <= now());
        if (!expired.length) continue;
        expired.forEach((c) => (c.typingUntil = 0));
        out.push({ to: 'room', room: room.id, payload: { type: 'typing', names: typingNames(room.id) } });
      }
      return out;
    },

    /** Para o servidor saber quem recebe um envio de sala. */
    members(room) {
      return [...clients.entries()].filter(([, c]) => c.room === room).map(([id]) => id);
    },
  };
}
