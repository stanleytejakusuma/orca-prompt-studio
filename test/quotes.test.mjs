import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_QUOTES, MAX_SNIPPET_BYTES, addQuote, appendQuotes, byteLength, clearQuotes, createQueue, formatQuotes, moveQuote, normalizeQuotes, removeQuote } from '../src/quotes.mjs';

test('adds P1, P2 and formats a Markdown Queued Context block', () => {
  let q = addQuote(createQueue(), { label: 'spec', snippet: 'line one\nline two' });
  q = addQuote(q, { snippet: 'second' });
  assert.deepEqual(q.map((i) => i.id), ['P1', 'P2']);
  assert.equal(formatQuotes(q), '## Queued Context\n\n### P1 · spec\n> line one\n> line two\n\n### P2\n> second');
  assert.equal(formatQuotes([]), '');
  assert.equal(appendQuotes('OUT', q).startsWith('OUT\n\n## Queued Context'), true);
  assert.equal(appendQuotes('OUT', []), 'OUT\n');
});

test('caps at 12 items', () => {
  let q = createQueue();
  for (let i = 0; i < MAX_QUOTES; i += 1) q = addQuote(q, { snippet: 's' + i });
  assert.equal(q.length, 12);
  assert.equal(q[11].id, 'P12');
  assert.throws(() => addQuote(q, { snippet: 'x' }), RangeError);
  assert.throws(() => normalizeQuotes(Array.from({ length: 13 }, () => ({ snippet: 'x' }))), RangeError);
});

test('remove renumbers, move reorders, clear empties', () => {
  let q = ['a', 'b', 'c'].reduce((acc, s) => addQuote(acc, { snippet: s }), createQueue());
  q = removeQuote(q, 'P2');
  assert.deepEqual(q.map((i) => [i.id, i.snippet]), [['P1', 'a'], ['P2', 'c']]);
  q = moveQuote(q, 'P2', -1);
  assert.deepEqual(q.map((i) => i.snippet), ['c', 'a']);
  assert.deepEqual(moveQuote(q, 'P1', -1), q);
  assert.deepEqual(clearQuotes(), []);
});

test('snippets are byte-bounded on code point boundaries and sanitized', () => {
  const [item] = normalizeQuotes([{ snippet: '\u00e9'.repeat(MAX_SNIPPET_BYTES) }]);
  assert.ok(byteLength(item.snippet) <= MAX_SNIPPET_BYTES);
  assert.doesNotMatch(item.snippet, /\ufffd/);
  const [clean] = normalizeQuotes([{ label: 'a\u202eb', snippet: 'x\u001b[31my\u202ez' }]);
  assert.equal(clean.label, 'ab');
  assert.equal(clean.snippet, 'xyz');
  assert.deepEqual(normalizeQuotes([{ snippet: '   ' }]), []);
  assert.throws(() => normalizeQuotes('nope'), TypeError);
});
