// Conexão WebSocket que se recupera sozinha: reconecta com espera crescente (com
// variação aleatória, para mil clientes não voltarem no mesmo milissegundo), refaz
// a entrada na sala e reenvia as mensagens que ficaram na fila.

export function backoffDelay(attempt, random = Math.random) {
  const base = Math.min(15000, 500 * 2 ** attempt);
  return Math.round(base / 2 + (random() * base) / 2);
}

/**
 * @param {{ url: string, onMessage: (msg: object) => void, onStatus: (s: 'connecting'|'online'|'offline', info?: object) => void,
 *   WebSocketImpl?: typeof WebSocket, timers?: { setTimeout: Function, clearTimeout: Function }, random?: () => number }} options
 */
export function createConnection({ url, onMessage, onStatus, WebSocketImpl = globalThis.WebSocket, timers = globalThis, random = Math.random }) {
  let ws = null;
  let attempt = 0;
  let retryTimer = null;
  let closed = false;
  let joinMessage = null;
  const outbox = []; // mensagens de chat esperando conexão

  function open() {
    onStatus('connecting');
    ws = new WebSocketImpl(url);
    ws.addEventListener('open', () => {
      attempt = 0;
      onStatus('online');
      if (joinMessage) ws.send(JSON.stringify(joinMessage));
    });
    ws.addEventListener('message', (e) => {
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      // só depois de entrar na sala a fila pode ser enviada
      if (msg.type === 'welcome') flush();
      onMessage(msg);
    });
    ws.addEventListener('close', () => {
      if (closed) return;
      const delay = backoffDelay(attempt++, random);
      onStatus('offline', { retryInMs: delay });
      retryTimer = timers.setTimeout(open, delay);
    });
  }

  function flush() {
    while (outbox.length && ws?.readyState === 1) ws.send(JSON.stringify(outbox.shift()));
  }

  open();

  return {
    /** Entrar (ou trocar de) sala; repetido automaticamente a cada reconexão. */
    join(name, room) {
      joinMessage = { type: 'join', name, room };
      if (ws?.readyState === 1) ws.send(JSON.stringify(joinMessage));
    },
    /** Mensagem de chat: vai agora ou fica na fila até reconectar. */
    sendMessage(text, clientMsgId) {
      const msg = { type: 'message', text, clientMsgId };
      if (ws?.readyState === 1) ws.send(JSON.stringify(msg));
      else outbox.push(msg);
    },
    /** "Digitando" não vale a pena guardar: se está offline, descarta. */
    sendTyping(active) {
      if (ws?.readyState === 1) ws.send(JSON.stringify({ type: 'typing', active }));
    },
    pending: () => outbox.length,
    retryNow() {
      if (ws?.readyState === 1 || ws?.readyState === 0) return;
      timers.clearTimeout(retryTimer);
      attempt = 0;
      open();
    },
    close() {
      closed = true;
      timers.clearTimeout(retryTimer);
      ws?.close();
    },
  };
}
