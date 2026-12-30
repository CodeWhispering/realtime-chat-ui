import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createChatServer, originAllowed } from '../server/app.js';

let server;
let base;
const sockets = [];
afterEach(async () => {
  sockets.forEach((s) => {
    s.on('error', () => {}); // sockets recusados ainda estão "conectando"
    s.terminate();
  });
  sockets.length = 0;
  await new Promise((r) => server.close(r));
});

async function start(options) {
  ({ server } = createChatServer(options));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `127.0.0.1:${server.address().port}`;
}

/** Cliente de teste: guarda tudo que chega e espera por um tipo de mensagem. */
function client(origin = `http://${base}`) {
  const ws = new WebSocket(`ws://${base}/ws`, { origin });
  sockets.push(ws);
  const inbox = [];
  const waiters = [];
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString());
    inbox.push(msg);
    for (const w of [...waiters]) if (w.test(msg)) {
      waiters.splice(waiters.indexOf(w), 1);
      w.resolve(msg);
    }
  });
  const next = (type, pred = () => true) =>
    new Promise((resolve, reject) => {
      const found = inbox.find((m) => m.type === type && pred(m));
      if (found) return resolve(found);
      waiters.push({ test: (m) => m.type === type && pred(m), resolve });
      setTimeout(() => reject(new Error(`esperando ${type}`)), 3000);
    });
  const send = (obj) => ws.send(JSON.stringify(obj));
  const opened = new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.on('error', reject);
  });
  return { ws, inbox, next, send, opened };
}

describe('servidor WebSocket', () => {
  it('conversa entre dois clientes, com presença e digitando', async () => {
    await start();
    const ana = client();
    const bia = client();
    await Promise.all([ana.opened, bia.opened]);
    expect((await ana.next('hello')).rooms.map((r) => r.id)).toEqual(['geral', 'dev', 'off-topic']);

    ana.send({ type: 'join', name: 'Ana', room: 'geral' });
    await ana.next('welcome');
    bia.send({ type: 'join', name: 'Bia', room: 'geral' });
    expect((await bia.next('welcome')).users).toEqual(['Ana', 'Bia']);
    expect((await ana.next('presence', (m) => m.event?.name === 'Bia')).users).toEqual(['Ana', 'Bia']);

    bia.send({ type: 'typing', active: true });
    expect((await ana.next('typing', (m) => m.names.length === 1)).names).toEqual(['Bia']);
    bia.send({ type: 'message', text: 'Olá, Ana! 👋', clientMsgId: 'b1' });
    const received = await ana.next('message');
    expect(received.message).toMatchObject({ author: 'Bia', text: 'Olá, Ana! 👋' });
    expect((await bia.next('message')).message.clientMsgId).toBe('b1'); // eco para confirmar o envio

    bia.ws.close();
    expect((await ana.next('presence', (m) => m.event?.kind === 'leave')).users).toEqual(['Ana']);
  });

  it('recusa origem de outro site e caminho errado', async () => {
    await start();
    await expect(client('https://site-malicioso.example').opened).rejects.toThrow('HTTP 403');
    const wrong = new WebSocket(`ws://${base}/outro`, { origin: `http://${base}` });
    sockets.push(wrong);
    await expect(new Promise((resolve, reject) => {
      wrong.on('open', resolve);
      wrong.on('unexpected-response', (_q, r) => reject(new Error(`HTTP ${r.statusCode}`)));
    })).rejects.toThrow('HTTP 403');
  });

  it('origem extra autorizada por configuração', async () => {
    await start({ allowedOrigins: ['http://localhost:5173'] });
    await client('http://localhost:5173').opened;
  });

  it('mensagens malformadas e grandes demais', async () => {
    await start();
    const c = client();
    await c.opened;
    c.ws.send('{não é json');
    expect((await c.next('error')).code).toBe('bad-json');
    c.send({ type: 'hackear' });
    expect((await c.next('error', (m) => m.code !== 'bad-json')).code).toBe('unknown-type');
    const closed = new Promise((r) => c.ws.on('close', (code) => r(code)));
    c.ws.send('x'.repeat(10 * 1024));
    expect(await closed).toBe(1009); // mensagem grande demais
  });

  it('origem: funções auxiliares e saúde', async () => {
    expect(originAllowed('http://a.com:3003', 'a.com:3003')).toBe(true);
    expect(originAllowed('http://b.com', 'a.com:3003')).toBe(false);
    expect(originAllowed(undefined, 'a.com')).toBe(false);
    expect(originAllowed('lixo', 'a.com')).toBe(false);
    await start();
    expect(await (await fetch(`http://${base}/health`)).json()).toEqual({ ok: true, connections: 0 });
  });
});
