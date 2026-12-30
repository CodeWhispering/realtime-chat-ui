// Servidor HTTP + WebSocket. Toda regra de chat está em hub.js; aqui ficam
// conexão, protocolo JSON, verificação de origem, pulsação e arquivos do site.

import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, normalize, relative } from 'node:path';
import { WebSocketServer } from 'ws';
import { createHub } from './hub.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; connect-src 'self' ws: wss:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
};
const MAX_PAYLOAD = 8 * 1024;

/**
 * Origem permitida: a mesma do servidor (Host) ou uma da lista ALLOWED_ORIGINS.
 * Navegadores sempre mandam Origin no WebSocket; isso impede outro site de usar
 * o chat em nome do visitante (cross-site WebSocket hijacking).
 */
export function originAllowed(origin, host, allowed = []) {
  if (!origin) return false;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (allowed.includes(url.origin)) return true;
  return url.host === host;
}

export function createChatServer({ staticDir = null, allowedOrigins = [], heartbeatMs = 30000, hub = createHub() } = {}) {
  const sockets = new Map(); // clientId → ws

  async function serveStatic(req, res) {
    if (!staticDir || req.method !== 'GET') return false;
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    } catch {
      return false;
    }
    let file = join(staticDir, normalize(pathname === '/' ? '/index.html' : pathname));
    const rel = relative(staticDir, file);
    if (rel.startsWith('..') || isAbsolute(rel)) return false;
    try {
      if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', ...SECURITY_HEADERS });
      res.end(body);
      return true;
    } catch {
      return false;
    }
  }

  const server = createServer(async (req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, connections: sockets.size }));
    }
    if (await serveStatic(req, res)) return;
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
    res.end('Não encontrado');
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });

  server.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url, 'http://x');
    if (pathname !== '/ws' || !originAllowed(req.headers.origin, req.headers.host, allowedOrigins)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  function deliver(outgoing) {
    for (const item of outgoing) {
      const data = JSON.stringify(item.payload);
      const targets = item.to === 'client' ? [item.clientId] : hub.members(item.room).filter((id) => id !== item.except);
      for (const id of targets) {
        const ws = sockets.get(id);
        if (ws?.readyState === 1) ws.send(data);
      }
    }
  }

  const HANDLERS = {
    join: (id, msg) => hub.join(id, { name: msg.name, room: msg.room }),
    message: (id, msg) => hub.message(id, { text: msg.text, clientMsgId: msg.clientMsgId }),
    typing: (id, msg) => hub.typing(id, { active: Boolean(msg.active) }),
  };

  wss.on('connection', (ws) => {
    const id = randomUUID();
    sockets.set(id, ws);
    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));
    deliver(hub.connect(id));

    ws.on('message', (raw, isBinary) => {
      let msg;
      try {
        if (isBinary) throw new Error();
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return deliver([{ to: 'client', clientId: id, payload: { type: 'error', code: 'bad-json', message: 'Formato inválido.' } }]);
      }
      const handler = msg && typeof msg === 'object' ? HANDLERS[msg.type] : null;
      if (!handler) return deliver([{ to: 'client', clientId: id, payload: { type: 'error', code: 'unknown-type', message: 'Tipo de mensagem desconhecido.' } }]);
      deliver(handler(id, msg));
    });

    ws.on('close', () => {
      sockets.delete(id);
      deliver(hub.disconnect(id));
    });
    ws.on('error', () => ws.terminate());
  });

  // Pulsação: derruba conexões mortas (Wi-Fi caiu, notebook dormiu) e expira "digitando…".
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, heartbeatMs);
  const sweeper = setInterval(() => deliver(hub.sweep()), 1000);

  const close = server.close.bind(server);
  server.close = (callback) => {
    clearInterval(heartbeat);
    clearInterval(sweeper);
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    const result = close(callback);
    server.closeAllConnections?.(); // conexões keep-alive ociosas segurariam o close()
    return result;
  };

  return { server, connections: () => sockets.size };
}
