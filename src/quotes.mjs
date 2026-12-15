// Pure batch select-to-quote queue. Items are P1, P2, ... renumbered on every change.
import { stripUnsafe } from './guard.mjs';

export const MAX_QUOTES = 12;
export const MAX_SNIPPET_BYTES = 4096;
export const MAX_LABEL_CHARS = 60;
export const MAX_TOTAL_BYTES = 24576;

const encoder = new TextEncoder();
export const byteLength = (text) => encoder.encode(text).length;

/** Truncates to at most maxBytes UTF-8 bytes without splitting a code point. */
export function truncateBytes(text, maxBytes) {
  if (byteLength(text) <= maxBytes) return text;
  let out = '';
  let used = 0;
  for (const ch of text) {
    const n = byteLength(ch);
    if (used + n > maxBytes) break;
    out += ch;
    used += n;
  }
  return out;
}

const number = (items) => items.map((item, i) => ({ id: `P${i + 1}`, label: item.label, snippet: item.snippet }));

export function createQueue() {
  return [];
}

/** Validates/clamps raw items (e.g. from a panel request). Throws on > MAX_QUOTES. */
export function normalizeQuotes(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new TypeError('quotes must be an array');
  if (raw.length > MAX_QUOTES) throw new RangeError(`At most ${MAX_QUOTES} quotes are allowed.`);
  const items = [];
  let total = 0;
  for (const entry of raw) {
    const snippet = truncateBytes(stripUnsafe(entry?.snippet).trim(), MAX_SNIPPET_BYTES);
    if (!snippet) continue;
    const label = stripUnsafe(entry?.label).replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL_CHARS);
    total += byteLength(snippet);
    if (total > MAX_TOTAL_BYTES) throw new RangeError('Quote queue is too large.');
    items.push({ label, snippet });
  }
  return number(items);
}

export function addQuote(queue, { label = '', snippet = '' } = {}) {
  if (queue.length >= MAX_QUOTES) throw new RangeError(`At most ${MAX_QUOTES} quotes are allowed.`);
  return normalizeQuotes([...queue, { label, snippet }]);
}

export function removeQuote(queue, id) {
  return number(queue.filter((item) => item.id !== id));
}

export function moveQuote(queue, id, delta) {
  const from = queue.findIndex((item) => item.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= queue.length) return queue;
  const next = [...queue];
  [next[from], next[to]] = [next[to], next[from]];
  return number(next);
}

export function clearQuotes() {
  return [];
}

/** Markdown block appended to any mode output. Empty string when nothing is queued. */
export function formatQuotes(queue) {
  if (!queue.length) return '';
  const blocks = queue.map((item) => {
    const head = item.label ? `${item.id} · ${item.label}` : item.id;
    const body = item.snippet.split('\n').map((line) => `> ${line}`).join('\n');
    return `### ${head}\n${body}`;
  });
  return `## Queued Context\n\n${blocks.join('\n\n')}`;
}

export function appendQuotes(output, queue) {
  const block = formatQuotes(queue);
  return block ? `${output.trimEnd()}\n\n${block}\n` : `${output.trimEnd()}\n`;
}
