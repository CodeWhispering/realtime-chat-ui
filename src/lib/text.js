// Texto das mensagens: quebra em pedaços (texto, link, menção, código) para montar
// o DOM com textContent. Nada de innerHTML com o que outra pessoa digitou.

const TOKEN_RE = /(`[^`\n]{1,200}`)|(https?:\/\/[^\s<>"']+)|(@[\p{L}\p{N}_-]{2,24})/gu;

/** @returns {{ type: 'text'|'code'|'link'|'mention', value: string, href?: string }[]} */
export function tokenize(text) {
  const out = [];
  let last = 0;
  for (const m of String(text).matchAll(TOKEN_RE)) {
    if (m.index > last) out.push({ type: 'text', value: text.slice(last, m.index) });
    if (m[1]) out.push({ type: 'code', value: m[1].slice(1, -1) });
    else if (m[2]) {
      // pontuação colada no fim não faz parte do link: "veja https://x.com."
      const trimmed = m[2].replace(/[.,;:!?)\]]+$/, '');
      out.push({ type: 'link', value: trimmed, href: trimmed });
      if (trimmed.length < m[2].length) out.push({ type: 'text', value: m[2].slice(trimmed.length) });
    } else out.push({ type: 'mention', value: m[3] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ type: 'text', value: text.slice(last) });
  return out;
}

/** A mensagem menciona este apelido? (sem diferenciar maiúsculas/acentos; espaço vira _) */
export function mentions(text, name) {
  if (!name) return false;
  const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const target = fold(name.replace(/\s+/g, '_'));
  return tokenize(text).some((t) => t.type === 'mention' && fold(t.value.slice(1)) === target);
}

const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();

export function dayLabel(t, now = Date.now()) {
  if (sameDay(t, now)) return 'Hoje';
  if (sameDay(t, now - 86400000)) return 'Ontem';
  return new Date(t).toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: new Date(t).getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' });
}

export const timeLabel = (t) => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

/**
 * Organiza a linha do tempo: separador de dia, eventos (entrou/saiu) e mensagens
 * agrupadas por autor quando seguidas e com menos de 5 minutos de intervalo.
 */
export function buildTimeline(items, now = Date.now()) {
  const out = [];
  let prev = null;
  for (const item of [...items].sort((a, b) => a.at - b.at)) {
    if (!prev || !sameDay(prev.at, item.at)) out.push({ kind: 'day', label: dayLabel(item.at, now), key: `d${item.at}` });
    if (item.kind === 'event') out.push({ ...item });
    else {
      const continues = prev && prev.kind !== 'event' && prev.author === item.author && sameDay(prev.at, item.at) && item.at - prev.at < 5 * 60000;
      out.push({ ...item, kind: 'message', grouped: Boolean(continues) });
    }
    prev = item;
  }
  return out;
}

/** "Ana está digitando…", "Ana e Bia estão…", "Ana, Bia e mais 2…" */
export function typingText(names) {
  if (!names.length) return '';
  if (names.length === 1) return `${names[0]} está digitando…`;
  if (names.length === 2) return `${names[0]} e ${names[1]} estão digitando…`;
  return `${names[0]}, ${names[1]} e mais ${names.length - 2} estão digitando…`;
}

/** Cor do avatar a partir do nome (sempre a mesma para a mesma pessoa). */
export function avatarHue(name) {
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % 360;
}

export function initials(name) {
  const parts = String(name).trim().split(/[\s_-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? parts[0]?.[1] ?? '')).toUpperCase();
}
