import { describe, expect, it } from 'vitest';
import { LIMITS, createHub, createRateLimiter, sameName, validateName, validateText } from '../server/hub.js';

function setup() {
  let t = 1000;
  let n = 0;
  const clock = { now: () => t, advance: (ms) => (t += ms) };
  const hub = createHub({ now: clock.now, newId: () => `m${++n}` });
  return { hub, clock };
}
const payloads = (out, type) => out.filter((o) => o.payload.type === type);

describe('validação', () => {
  it('apelidos', () => {
    expect(validateName('  Luiz   Pedro ')).toEqual({ name: 'Luiz Pedro' });
    expect(validateName('João_2')).toEqual({ name: 'João_2' });
    expect(validateName('a').error).toMatch(/pelo menos 2/);
    expect(validateName('x'.repeat(25)).error).toMatch(/até 24/);
    expect(validateName('<script>').error).toMatch(/só letras/);
    expect(sameName('joão', 'JOAO')).toBe(true);
  });

  it('mensagens', () => {
    expect(validateText('  olá\r\nmundo  ')).toEqual({ text: 'olá\nmundo' });
    expect(validateText('a\n\n\n\n\nb')).toEqual({ text: 'a\n\nb' });
    expect(validateText('oi\u0007\u0000')).toEqual({ text: 'oi' });
    expect(validateText('   ').error).toBe('Mensagem vazia.');
    expect(validateText('x'.repeat(1001)).error).toMatch(/1000/);
    expect(validateText(42).error).toBeTruthy();
  });

  it('limite de envio em rajada', () => {
    let t = 0;
    const limiter = createRateLimiter({ burst: 3, refillMs: 1000, now: () => t });
    expect([1, 2, 3].map(() => limiter.take().ok)).toEqual([true, true, true]);
    expect(limiter.take()).toEqual({ ok: false, retryMs: 1000 });
    t += 1000;
    expect(limiter.take().ok).toBe(true);
  });
});

describe('salas', () => {
  it('entrar: boas-vindas com histórico, aviso aos outros e contagem nas salas', () => {
    const { hub } = setup();
    hub.connect('a');
    hub.connect('b');
    hub.join('a', { name: 'Ana', room: 'geral' });
    hub.message('a', { text: 'primeira' });
    const out = hub.join('b', { name: 'Bia', room: 'geral' });
    const welcome = payloads(out, 'welcome')[0];
    expect(welcome.clientId).toBe('b');
    expect(welcome.payload).toMatchObject({ you: 'Bia', room: 'geral', users: ['Ana', 'Bia'] });
    expect(welcome.payload.history.map((m) => m.text)).toEqual(['primeira']);
    const presence = payloads(out, 'presence')[0];
    expect(presence).toMatchObject({ to: 'room', room: 'geral', except: 'b', payload: { event: { kind: 'join', name: 'Bia' } } });
    const rooms = payloads(out, 'rooms')[0].payload.rooms;
    expect(rooms.find((r) => r.id === 'geral').count).toBe(2);
  });

  it('recusa apelido em uso na sala (sem diferenciar maiúsculas e acentos), sala inexistente e nome inválido', () => {
    const { hub } = setup();
    hub.connect('a');
    hub.connect('b');
    hub.join('a', { name: 'João', room: 'geral' });
    expect(payloads(hub.join('b', { name: 'joao', room: 'geral' }), 'error')[0].payload.code).toBe('name-taken');
    expect(payloads(hub.join('b', { name: 'joao', room: 'dev' }), 'welcome')).toHaveLength(1); // outra sala, pode
    expect(payloads(hub.join('b', { name: 'X', room: 'dev' }), 'error')[0].payload.code).toBe('invalid-name');
    expect(payloads(hub.join('b', { name: 'Beto', room: 'nada' }), 'error')[0].payload.code).toBe('invalid-room');
  });

  it('trocar de sala avisa a sala antiga', () => {
    const { hub } = setup();
    hub.connect('a');
    hub.join('a', { name: 'Ana', room: 'geral' });
    const out = hub.join('a', { name: 'Ana', room: 'dev' });
    const leave = payloads(out, 'presence').find((o) => o.room === 'geral');
    expect(leave.payload).toMatchObject({ users: [], event: { kind: 'leave', name: 'Ana' } });
    expect(hub.members('dev')).toEqual(['a']);
  });

  it('desconectar avisa a sala e atualiza as contagens', () => {
    const { hub } = setup();
    hub.connect('a');
    hub.connect('b');
    hub.join('a', { name: 'Ana', room: 'geral' });
    hub.join('b', { name: 'Bia', room: 'geral' });
    const out = hub.disconnect('a');
    expect(payloads(out, 'presence')[0].payload).toMatchObject({ users: ['Bia'], event: { kind: 'leave', name: 'Ana' } });
    expect(payloads(out, 'rooms')).toHaveLength(1);
  });
});

describe('mensagens', () => {
  it('envia para a sala, guarda histórico limitado e exige estar numa sala', () => {
    const { hub } = setup();
    hub.connect('a');
    expect(payloads(hub.message('a', { text: 'oi' }), 'error')[0].payload.code).toBe('not-joined');
    hub.join('a', { name: 'Ana', room: 'geral' });
    const [out] = hub.message('a', { text: '  oi  ', clientMsgId: 'c1' });
    expect(out).toMatchObject({ to: 'room', room: 'geral', payload: { type: 'message', message: { id: 'm1', author: 'Ana', text: 'oi', clientMsgId: 'c1', at: 1000 } } });
  });

  it('reenvio com o mesmo id não duplica', () => {
    const { hub } = setup();
    hub.connect('a');
    hub.join('a', { name: 'Ana', room: 'geral' });
    hub.message('a', { text: 'oi', clientMsgId: 'c1' });
    expect(hub.message('a', { text: 'oi', clientMsgId: 'c1' })).toEqual([{ to: 'client', clientId: 'a', payload: { type: 'ack', clientMsgId: 'c1', duplicate: true } }]);
  });

  it('limite de mensagens seguidas', () => {
    const { hub, clock } = setup();
    hub.connect('a');
    hub.join('a', { name: 'Ana', room: 'geral' });
    for (let i = 0; i < LIMITS.burst; i++) expect(payloads(hub.message('a', { text: `m${i}` }), 'message')).toHaveLength(1);
    const blocked = payloads(hub.message('a', { text: 'mais uma', clientMsgId: 'x' }), 'error')[0].payload;
    expect(blocked).toMatchObject({ code: 'rate-limited', clientMsgId: 'x' });
    expect(blocked.retryMs).toBeGreaterThan(0);
    clock.advance(LIMITS.refillMs);
    expect(payloads(hub.message('a', { text: 'agora vai' }), 'message')).toHaveLength(1);
  });

  it('histórico guarda só as últimas', () => {
    const { hub, clock } = setup();
    hub.connect('a');
    hub.join('a', { name: 'Ana', room: 'geral' });
    for (let i = 0; i < LIMITS.history + 5; i++) {
      clock.advance(LIMITS.refillMs);
      hub.message('a', { text: `m${i}` });
    }
    hub.connect('b');
    const welcome = payloads(hub.join('b', { name: 'Bia', room: 'geral' }), 'welcome')[0].payload;
    expect(welcome.history).toHaveLength(LIMITS.history);
    expect(welcome.history[0].text).toBe('m5');
  });
});

describe('digitando', () => {
  it('avisa só na mudança, some ao enviar e expira sozinho', () => {
    const { hub, clock } = setup();
    hub.connect('a');
    hub.connect('b');
    hub.join('a', { name: 'Ana', room: 'geral' });
    hub.join('b', { name: 'Bia', room: 'geral' });
    expect(hub.typing('a', { active: true })[0]).toMatchObject({ except: 'a', payload: { type: 'typing', names: ['Ana'] } });
    expect(hub.typing('a', { active: true })).toEqual([]); // continua digitando: nada novo
    const sent = hub.message('a', { text: 'pronto' });
    expect(payloads(sent, 'typing')[0].payload.names).toEqual([]);
    hub.typing('b', { active: true });
    clock.advance(LIMITS.typingMs + 1);
    expect(hub.sweep()[0].payload.names).toEqual([]);
    expect(hub.sweep()).toEqual([]);
  });
});
