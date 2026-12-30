import { describe, expect, it } from 'vitest';
import { backoffDelay, createConnection } from '../src/lib/connection.js';
import { avatarHue, buildTimeline, dayLabel, initials, mentions, tokenize, typingText } from '../src/lib/text.js';

describe('texto das mensagens', () => {
  it('separa links, menções e código', () => {
    expect(tokenize('oi @Bia, veja https://exemplo.com/a?b=1. e `npm test`')).toEqual([
      { type: 'text', value: 'oi ' },
      { type: 'mention', value: '@Bia' },
      { type: 'text', value: ', veja ' },
      { type: 'link', value: 'https://exemplo.com/a?b=1', href: 'https://exemplo.com/a?b=1' },
      { type: 'text', value: '.' },
      { type: 'text', value: ' e ' },
      { type: 'code', value: 'npm test' },
    ]);
  });

  it('não transforma esquemas perigosos em link', () => {
    expect(tokenize('javascript:alert(1)')).toEqual([{ type: 'text', value: 'javascript:alert(1)' }]);
    expect(tokenize('<img src=x onerror=1>')).toEqual([{ type: 'text', value: '<img src=x onerror=1>' }]);
  });

  it('menção ao meu apelido (acentos, maiúsculas, espaço vira _)', () => {
    expect(mentions('valeu @joao', 'João')).toBe(true);
    expect(mentions('oi @Luiz_Pedro', 'Luiz Pedro')).toBe(true);
    expect(mentions('oi @Luizinho', 'Luiz')).toBe(false);
    // @ no meio de um e-mail também casa; aceitável para um chat (o Slack faz o mesmo)
    expect(mentions('fale com @joao.', 'joao')).toBe(true);
  });

  it('agrupa por autor, separa dias e mantém eventos', () => {
    const day = new Date(2026, 11, 2, 10).getTime();
    const items = [
      { id: 1, author: 'Ana', text: 'a', at: day },
      { id: 2, author: 'Ana', text: 'b', at: day + 60000 },
      { id: 3, author: 'Ana', text: 'c', at: day + 10 * 60000 },
      { kind: 'event', action: 'join', name: 'Bia', at: day + 11 * 60000 },
      { id: 4, author: 'Ana', text: 'd', at: day + 12 * 60000 },
      { id: 5, author: 'Bia', text: 'e', at: day + 86400000 },
    ];
    const t = buildTimeline(items, day + 86400000);
    expect(t.map((i) => (i.kind === 'day' ? i.label : i.kind === 'event' ? 'evento' : `${i.text}${i.grouped ? '+' : ''}`))).toEqual(['Ontem', 'a', 'b+', 'c', 'evento', 'd', 'Hoje', 'e']);
  });

  it('auxiliares', () => {
    expect(typingText([])).toBe('');
    expect(typingText(['Ana'])).toBe('Ana está digitando…');
    expect(typingText(['Ana', 'Bia'])).toBe('Ana e Bia estão digitando…');
    expect(typingText(['Ana', 'Bia', 'Caio', 'Duda'])).toBe('Ana, Bia e mais 2 estão digitando…');
    expect(initials('Luiz Pedro')).toBe('LP');
    expect(initials('ana')).toBe('AN');
    expect(avatarHue('Ana')).toBe(avatarHue('Ana'));
    expect(dayLabel(new Date(2026, 0, 5).getTime(), new Date(2026, 11, 2).getTime())).toBe('5 de janeiro');
  });
});

describe('conexão', () => {
  function fakeEnv() {
    const sockets = [];
    const timeouts = [];
    class FakeWS extends EventTarget {
      constructor(url) {
        super();
        this.url = url;
        this.readyState = 0;
        this.sent = [];
        sockets.push(this);
      }
      send(data) {
        this.sent.push(JSON.parse(data));
      }
      close() {
        this.readyState = 3;
      }
      open() {
        this.readyState = 1;
        this.dispatchEvent(new Event('open'));
      }
      receive(obj) {
        this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(obj) }));
      }
      drop() {
        this.readyState = 3;
        this.dispatchEvent(new Event('close'));
      }
    }
    const timers = { setTimeout: (fn, ms) => timeouts.push({ fn, ms }) && timeouts.length, clearTimeout: () => {} };
    return { FakeWS, sockets, timeouts, timers };
  }

  it('espera crescente com variação', () => {
    expect(backoffDelay(0, () => 0)).toBe(250);
    expect(backoffDelay(0, () => 1)).toBe(500);
    expect(backoffDelay(3, () => 1)).toBe(4000);
    expect(backoffDelay(20, () => 1)).toBe(15000);
  });

  it('reentra na sala, guarda mensagens offline e reenvia depois do welcome', () => {
    const { FakeWS, sockets, timeouts, timers } = fakeEnv();
    const statuses = [];
    const received = [];
    const conn = createConnection({ url: 'ws://x/ws', WebSocketImpl: FakeWS, timers, random: () => 1, onStatus: (s) => statuses.push(s), onMessage: (m) => received.push(m.type) });
    sockets[0].open();
    conn.join('Ana', 'geral');
    expect(sockets[0].sent).toEqual([{ type: 'join', name: 'Ana', room: 'geral' }]);

    sockets[0].drop();
    expect(statuses.at(-1)).toBe('offline');
    expect(timeouts[0].ms).toBe(500);
    conn.sendMessage('oi enquanto offline', 'c1');
    conn.sendTyping(true); // descartado
    expect(conn.pending()).toBe(1);

    timeouts[0].fn(); // reconecta
    sockets[1].open();
    expect(sockets[1].sent).toEqual([{ type: 'join', name: 'Ana', room: 'geral' }]);
    sockets[1].receive({ type: 'welcome' });
    expect(sockets[1].sent.at(-1)).toEqual({ type: 'message', text: 'oi enquanto offline', clientMsgId: 'c1' });
    expect(conn.pending()).toBe(0);
    expect(received).toEqual(['welcome']);
    expect(statuses).toEqual(['connecting', 'online', 'offline', 'connecting', 'online']);

    sockets[1].dispatchEvent(Object.assign(new Event('message'), { data: '{quebrado' })); // ignorado
    conn.close();
    sockets[1].drop();
    expect(timeouts).toHaveLength(1); // fechou de propósito: não reconecta
  });

  it('a espera cresce a cada falha seguida e zera ao conectar', () => {
    const { FakeWS, sockets, timeouts, timers } = fakeEnv();
    createConnection({ url: 'ws://x', WebSocketImpl: FakeWS, timers, random: () => 1, onStatus() {}, onMessage() {} });
    sockets[0].drop();
    timeouts[0].fn();
    sockets[1].drop();
    timeouts[1].fn();
    sockets[2].open();
    sockets[2].drop();
    expect(timeouts.map((t) => t.ms)).toEqual([500, 1000, 500]);
  });
});
