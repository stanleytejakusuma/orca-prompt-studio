import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MODES, MODE_IDS, modeCatalog, runOffline, modelMessages } from '../src/modes.mjs';
import { addQuote, createQueue } from '../src/quotes.mjs';

const ROUGH = 'um so I want the export button to, you know, save a CSV. It must not block the UI. Done when the file opens in Excel.';

test('catalog has exactly the four modes with guide metadata', () => {
  assert.deepEqual(MODE_IDS, ['promptify', 'in_your_own_words', 'reframe', 'attack_premise']);
  const catalog = modeCatalog();
  assert.equal(catalog.length, 4);
  for (const m of catalog) {
    assert.ok(m.title && m.badge && m.bestWhen && m.skipWhen, m.id);
    assert.equal(typeof m.build, 'undefined');
  }
  assert.equal(MODES.promptify.badge, 'Clear goal');
  assert.equal(MODES.in_your_own_words.badge, 'pstack · ≤100w playback');
  assert.equal(MODES.reframe.badge, 'pstack · Fuzzy problem');
  assert.equal(MODES.attack_premise.badge, 'High stakes · @poteto');
  assert.equal(MODES.promptify.bestWhen, 'You already know what you want, but your dictation or rough notes are messy.');
  assert.equal(MODES.attack_premise.skipWhen, 'Low-risk throwaway experiment.');
});

test('promptify emits GOAL / CONSTRAINTS / DONE WHEN and QUOTED CONTEXT only with quotes', () => {
  const out = runOffline('promptify', ROUGH);
  for (const h of ['GOAL', 'CONSTRAINTS', 'DONE WHEN']) assert.match(out, new RegExp('^' + h + '$', 'm'));
  assert.doesNotMatch(out, /QUOTED CONTEXT/);
  assert.doesNotMatch(out, /\bum\b|you know/i);
  assert.match(out, /must not block the UI/);
  assert.match(out, /Done when the file opens in Excel/);
  const q = addQuote(createQueue(), { label: 'spec', snippet: 'CSV uses UTF-8' });
  const withQ = runOffline('promptify', ROUGH, q);
  assert.match(withQ, /^QUOTED CONTEXT$/m);
  assert.match(withQ, /## Queued Context/);
  assert.match(withQ, /P1 · spec/);
});

test('in_your_own_words: <=100 word playback, [?] guesses, closing question', () => {
  const long = Array.from({ length: 300 }, (_, i) => 'word' + i).join(' ');
  for (const input of [ROUGH, long, 'make it better somehow']) {
    const out = runOffline('in_your_own_words', input);
    const playback = out.split('\n\nGUESSES')[0];
    assert.ok(playback.split(/\s+/).length <= 100, 'playback words');
    assert.match(out, /\[\?\]/);
    assert.ok(out.trimEnd().endsWith("What's off before we start?"));
  }
  assert.match(runOffline('in_your_own_words', 'make it better somehow'), /\[\?\] "better"/);
});

test('reframe emits 2-3 framings, one recommended, and a sharper ask', () => {
  const out = runOffline('reframe', 'The sync code feels tangled and I cannot tell why.');
  const n = out.match(/^\d\. /gm).length;
  assert.ok(n >= 2 && n <= 3);
  assert.equal(out.match(/Recommended/g).length, 1);
  assert.match(out, /Signs it fits/);
  assert.match(out, /Breaks when/);
  assert.match(out, /^SHARPER ASK$/m);
});

test('attack_premise emits stress test plus deterministic verification gates', () => {
  const out = runOffline('attack_premise', 'Replace the queue with a new service. Everyone will migrate.');
  for (const h of ['PREMISE', 'HIDDEN ASSUMPTIONS', 'YAGNI CUTS', 'FAILURE MODES', 'VERIFICATION GATES']) assert.match(out, new RegExp(h));
  assert.match(out, /Single point of failure/);
  assert.match(out, /what usually lies/);
  assert.match(out, /zero tests run/i);
});

test('offline builders mask secrets and are deterministic', () => {
  const secret = 'sk-' + 'a'.repeat(24);
  const a = runOffline('promptify', 'use key ' + secret + ' to call the API');
  assert.doesNotMatch(a, /sk-a{16}/);
  assert.match(a, /REDACTED/);
  assert.equal(runOffline('reframe', ROUGH), runOffline('reframe', ROUGH));
});

test('model messages carry mode system prompt and quote ids; unknown mode throws', () => {
  const q = addQuote(createQueue(), { snippet: 'hello' });
  const msgs = modelMessages('reframe', 'x', q);
  assert.equal(msgs[0].role, 'system');
  assert.match(msgs[0].content, /2 to 3 distinct framings/);
  assert.match(msgs[1].content, /\[P1\]/);
  assert.throws(() => runOffline('nope', 'x'), RangeError);
});
