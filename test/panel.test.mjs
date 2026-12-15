import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';

const html = await readFile(new URL('../panel.html', import.meta.url), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
const flush = () => new Promise((r) => setTimeout(r, 0));

class FakeEl {
  constructor(tag, id = '') { this.tag = tag; this.id = id; this.children = []; this.attrs = {}; this.listeners = {}; this._text = ''; this.value = ''; this.hidden = false; this.disabled = false; }
  set innerHTML(v) { throw new Error('innerHTML used: ' + v); }
  get innerHTML() { throw new Error('innerHTML read'); }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k]; }
  appendChild(c) { this.children.push(c); return c; }
  replaceChildren(...kids) { this._text = ''; this.children = kids; }
  addEventListener(n, fn) { (this.listeners[n] ||= []).push(fn); }
  click() { (this.listeners.click || []).forEach((f) => f()); }
  walk() { return [this, ...this.children.flatMap((c) => (c.walk ? c.walk() : []))]; }
}

const STATE = {
  modes: [
    { id: 'promptify', title: 'Promptify', badge: 'Clear goal', bestWhen: 'BEST-A', skipWhen: 'SKIP-A' },
    { id: 'reframe', title: 'Reframe', badge: 'pstack · Fuzzy problem', bestWhen: 'BEST-B', skipWhen: 'SKIP-B' },
  ],
  endpoint: { configured: true, model: 'm1', endpointHost: 'h' }, last: null,
};

function mount({ state = STATE, refine = async () => ({ ok: true, source: 'offline', output: 'x', mode: 'promptify', warning: '' }) } = {}) {
  const els = new Map();
  const get = (id) => { if (!els.has(id)) els.set(id, new FakeEl('x', id)); return els.get(id); };
  const requests = [];
  const listeners = {};
  const context = {
    document: { getElementById: get, createElement: (t) => new FakeEl(t), createTextNode: (t) => { const n = new FakeEl('#text'); n.textContent = t; return n; } },
    window: { addEventListener: (n, f) => { listeners[n] = f; } },
    navigator: { clipboard: { writeText: async (t) => { context.copied = t; } } },
    orca: { plugin: { request: async (name, params) => { requests.push([name, params]); return name === 'prompt-studio-get-state' ? state : refine(params); } } },
    Promise, setTimeout, clearTimeout,
  };
  vm.runInNewContext(script, context);
  return { get, requests, listeners, context };
}

test('CSP meta is strict and the page has no innerHTML-family APIs or network calls', () => {
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">/);
  assert.ok(script);
  assert.doesNotMatch(html, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\s*\(|\bfetch\s*\(|<img|src\s*=|href\s*=/);
  assert.equal((html.match(/<script/g) || []).length, 1);
});

test('2x2 mode tiles show title + sub-label only; guide shows use/skip for selected mode', async () => {
  const p = mount(); await flush();
  const tiles = p.get('modes').children;
  assert.equal(tiles.length, 2);
  const text = p.get('modes').textContent;
  for (const s of ['Promptify', 'Clear goal', 'Reframe', 'pstack · Fuzzy problem']) assert.ok(text.includes(s), s);
  assert.ok(!text.includes('BEST-A') && !text.includes('Best when'));
  assert.match(html, /grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.doesNotMatch(html, /inset 3px 0 0/);
  assert.ok(p.get('guide-use').textContent.includes('Use when: BEST-A'));
  assert.ok(p.get('guide-skip').textContent.includes('Skip when: SKIP-A'));
  tiles[1].click();
  assert.equal(p.get('modes').children[1].getAttribute('aria-pressed'), 'true');
  assert.ok(p.get('guide-use').textContent.includes('Use when: BEST-B'));
  assert.ok(p.get('guide-skip').textContent.includes('Skip when: SKIP-B'));
  assert.ok(!p.get('guide-use').textContent.includes('BEST-A'));
  const all = p.get('all-list').textContent;
  for (const s of ['Promptify', 'BEST-A', 'SKIP-A', 'Reframe', 'BEST-B', 'SKIP-B']) assert.ok(all.includes(s), s);
  assert.match(html, /<details id="all-modes-guide"/);
});

test('configured: Refine with Model is primary, Offline Template secondary, model pill and host hint', async () => {
  const p = mount(); await flush();
  assert.equal(p.get('pill').textContent, '● m1');
  assert.equal(p.get('model').textContent, 'Refine with Model');
  assert.equal(p.get('model').getAttribute('class'), 'act primary');
  assert.equal(p.get('offline').textContent, 'Offline Template');
  assert.equal(p.get('offline').getAttribute('class'), 'act');
  assert.equal(p.get('model').disabled, false);
  assert.equal(p.get('hint').textContent, 'Model rewrites via h · Offline uses instant local template.');
});

test('unconfigured: Format Offline primary, Use Model disabled, settings hint', async () => {
  const p = mount({ state: { ...STATE, endpoint: { configured: false, model: '', endpointHost: '' } } }); await flush();
  assert.equal(p.get('pill').textContent, '● Offline');
  assert.equal(p.get('offline').textContent, 'Format Offline');
  assert.equal(p.get('offline').getAttribute('class'), 'act primary');
  assert.equal(p.get('model').textContent, 'Use Model');
  assert.equal(p.get('model').disabled, true);
  assert.match(p.get('hint').textContent, /Settings → Plugins → Prompt Studio/);
});

test('output area hidden until a result exists; copy switches to Copied', async () => {
  const p = mount(); await flush();
  assert.equal(p.get('result').hidden, true);
  assert.equal(p.get('empty').hidden, false);
  p.get('raw').value = 'x'; p.get('offline').click(); await flush(); await flush();
  assert.equal(p.get('result').hidden, false);
  assert.equal(p.get('empty').hidden, true);
  assert.equal(p.get('source').textContent, 'Offline Template');
  p.get('copy').click(); await flush(); await flush();
  assert.equal(p.get('copy').textContent, 'Copied');
});

test('Ctrl+Enter and Cmd+Enter in the textarea trigger refine; plain Enter does not', async () => {
  const p = mount(); await flush();
  p.get('raw').value = 'go';
  const fire = (ev) => (p.get('raw').listeners.keydown || []).forEach((f) => f({ preventDefault() {}, ...ev }));
  fire({ key: 'Enter' }); await flush();
  assert.equal(p.requests.filter((r) => r[0] === 'prompt-studio-refine').length, 0);
  fire({ key: 'Enter', ctrlKey: true }); await flush(); await flush();
  assert.equal(p.requests.at(-1)[0], 'prompt-studio-refine');
  assert.equal(p.requests.at(-1)[1].useModel, true);
  fire({ key: 'Enter', metaKey: true }); await flush(); await flush();
  assert.equal(p.requests.filter((r) => r[0] === 'prompt-studio-refine').length, 2);
});

test('selecting a mode and refining sends mode, input, quotes, useModel', async () => {
  const p = mount(); await flush();
  p.get('modes').children[1].click();
  assert.equal(p.get('modes').children[1].getAttribute('aria-pressed'), 'true');
  p.get('raw').value = 'rough';
  p.get('qlabel').value = 'L'; p.get('qsnippet').value = 'snip'; p.get('qadd').click();
  assert.equal(p.get('qcount').textContent, '1');
  p.get('model').click(); await flush(); await flush();
  const [name, params] = p.requests.at(-1);
  assert.equal(name, 'prompt-studio-refine');
  assert.deepEqual(JSON.parse(JSON.stringify(params)), { mode: 'reframe', rawInput: 'rough', quotes: [{ label: 'L', snippet: 'snip' }], useModel: true });
  p.get('offline').click(); await flush(); await flush();
  assert.equal(p.requests.at(-1)[1].useModel, false);
});

test('quote queue: P-numbering, removal, 12 cap, clear', async () => {
  const p = mount(); await flush();
  for (let i = 0; i < 14; i += 1) { p.get('qsnippet').value = 's' + i; p.get('qadd').click(); }
  assert.equal(p.get('qcount').textContent, '12');
  assert.equal(p.get('qadd').disabled, true);
  assert.ok(p.get('queue').textContent.includes('P12'));
  p.get('queue').children[0].children[1].click();
  assert.equal(p.get('qcount').textContent, '11');
  assert.ok(!p.get('queue').textContent.includes('P12'));
  p.get('qclear').click();
  assert.equal(p.get('qcount').textContent, '0');
});

const XSS = ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>'];

test('XSS payloads in input, quotes, model output, warning and mode text stay literal text', async () => {
  for (const payload of XSS) {
    const state = { ...STATE, modes: [{ id: 'promptify', title: payload, badge: payload, bestWhen: payload, skipWhen: payload }], endpoint: { configured: true, model: payload, endpointHost: payload } };
    const p = mount({ state, refine: async () => ({ ok: true, source: 'model', model: payload, output: payload, mode: 'promptify', warning: payload }) });
    await flush();
    p.get('raw').value = payload;
    p.get('qlabel').value = payload; p.get('qsnippet').value = payload; p.get('qadd').click();
    p.get('model').click(); await flush(); await flush();
    assert.equal(p.get('output').textContent, payload);
    assert.equal(p.get('warning').textContent, payload);
    assert.ok(p.get('source').textContent.includes(payload));
    assert.ok(p.get('queue').textContent.includes(payload));
    assert.ok(p.get('modes').textContent.includes(payload));
    for (const root of ['output', 'queue', 'modes', 'warning', 'pill', 'guide-use', 'guide-skip', 'all-list']) {
      for (const node of p.get(root).walk()) assert.ok(['x', 'button', 'span', 'b', 'div', '#text'].includes(node.tag), node.tag);
    }
    assert.equal(p.requests.at(-1)[1].rawInput, payload);
  }
});

test('warning banner shows when guard triggers and output is copyable', async () => {
  const p = mount({ refine: async () => ({ ok: true, source: 'offline', output: 'OUT', mode: 'promptify', warning: 'Secret-like content detected' }) });
  await flush();
  assert.equal(p.get('copy').disabled, true);
  p.get('raw').value = 'x'; p.get('offline').click(); await flush(); await flush();
  assert.equal(p.get('warning').hidden, false);
  assert.equal(p.get('source').textContent, 'Offline Template');
  p.get('copy').click(); await flush(); await flush();
  assert.equal(p.context.copied, 'OUT');
});
