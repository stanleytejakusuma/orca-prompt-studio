import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GET_STATE, REFINE, MAX_RESPONSE_BYTES, TIMEOUT_MS, createPromptStudio, validateEndpoint } from '../src/worker.mjs';
import manifest from '../orca-plugin.json' with { type: 'json' };
import * as entry from '../worker.mjs';

const KEY_NAME = 'PS_TEST_KEY';
const KEY = ['k-test-', '0123456789', 'abcdef'].join('');

function makeOrca(settings = {}) {
  const handlers = {};
  const disposed = [];
  return {
    handlers, disposed,
    host: { call: async (method) => { assert.equal(method, 'settings.get'); return { settings }; } },
    panels: { handle(name, fn) { handlers[name] = fn; return () => disposed.push(name); } },
  };
}

const configured = { endpointUrl: 'http://127.0.0.1:11434/v1/chat/completions', model: 'qwen-test', apiKeyEnvVar: '' };
const reply = (content, init = {}) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'content-type': 'application/json' }, ...init });

function setup(settings, fetchImpl, extra = {}) {
  const orca = makeOrca(settings);
  const studio = createPromptStudio({ orca, fetchImpl, env: { [KEY_NAME]: KEY }, ...extra });
  studio.activate();
  return { orca, studio, refine: (p) => orca.handlers[REFINE](p), state: () => orca.handlers[GET_STATE]() };
}

test('manifest: minimal capabilities, settings, panel and entry points', () => {
  assert.equal(manifest.execution, 'trusted-worker');
  assert.deepEqual(manifest.capabilities, [{ kind: 'settings:own' }]);
  assert.equal(manifest.license, 'MIT');
  assert.equal(manifest.version, '2.0.0');
  assert.deepEqual(manifest.contributes.settings.map((s) => s.key), ['endpointUrl', 'model', 'apiKeyEnvVar']);
  assert.equal(manifest.contributes.commands[0].id, 'prompt-studio.open');
  assert.equal(manifest.main, 'worker.mjs');
  assert.equal(typeof entry.default, 'function');
  assert.equal(typeof entry.deactivate, 'function');
});

test('unconfigured: offline fallback even when useModel is requested; never calls fetch', async () => {
  let calls = 0;
  const { refine } = setup({}, async () => { calls += 1; return reply('x'); });
  const a = await refine({ mode: 'promptify', rawInput: 'make a thing. It must be fast.', useModel: false });
  assert.equal(a.ok, true); assert.equal(a.source, 'offline'); assert.match(a.output, /^GOAL$/m);
  const b = await refine({ mode: 'promptify', rawInput: 'make a thing', useModel: true });
  assert.equal(b.source, 'offline'); assert.match(b.warning, /Settings → Plugins → Prompt Studio/);
  assert.equal(calls, 0);
});

test('configured + useModel: posts OpenAI-compatible request and returns model output', async () => {
  let seen;
  const { refine } = setup({ ...configured, apiKeyEnvVar: KEY_NAME }, async (url, init) => { seen = { url, init }; return reply('GOAL\nship it'); });
  const quotes = [{ label: 'q', snippet: 'ctx' }];
  const r = await refine({ mode: 'promptify', rawInput: 'ship it', quotes, useModel: true });
  assert.equal(r.ok, true); assert.equal(r.source, 'model'); assert.equal(r.mode, 'promptify');
  assert.match(r.output, /^GOAL\nship it/); assert.match(r.output, /## Queued Context/);
  assert.equal(seen.url, configured.endpointUrl);
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.redirect, 'error');
  assert.equal(seen.init.headers.authorization, 'Bearer ' + KEY);
  const body = JSON.parse(seen.init.body);
  assert.equal(body.model, 'qwen-test'); assert.equal(body.messages[0].role, 'system'); assert.equal(body.stream, false);
});

test('no Authorization header when no API key env var is configured', async () => {
  let headers;
  const { refine } = setup(configured, async (_u, init) => { headers = init.headers; return reply('ok'); });
  await refine({ mode: 'reframe', rawInput: 'x', useModel: true });
  assert.equal(headers.authorization, undefined);
});

test('secret-like input blocks remote transmission and falls back to masked offline', async () => {
  for (const secret of ['sk-' + 'z'.repeat(20), 'ghp_' + 'y'.repeat(22), '-----BEGIN PRIVATE KEY-----']) {
    let calls = 0;
    const { refine } = setup(configured, async () => { calls += 1; return reply('x'); });
    const r = await refine({ mode: 'promptify', rawInput: 'call api with ' + secret, useModel: true });
    assert.equal(calls, 0);
    assert.equal(r.source, 'offline');
    assert.match(r.warning, /blocked/);
    assert.ok(!r.output.includes(secret));
    const viaQuote = await refine({ mode: 'promptify', rawInput: 'harmless', quotes: [{ snippet: secret }], useModel: true });
    assert.equal(calls, 0);
    assert.ok(!viaQuote.output.includes(secret));
  }
});

test('credential echo in model response is rejected', async () => {
  const { refine } = setup({ ...configured, apiKeyEnvVar: KEY_NAME }, async () => reply('here: ' + KEY));
  const r = await refine({ mode: 'promptify', rawInput: 'hi', useModel: true });
  assert.equal(r.ok, false); assert.equal(r.source, 'offline');
  assert.ok(!JSON.stringify(r).includes(KEY));
  const { refine: refine2 } = setup(configured, async () => reply('token ghp_' + 'q'.repeat(25)));
  assert.equal((await refine2({ mode: 'promptify', rawInput: 'hi', useModel: true })).ok, false);
});

test('model output is stripped of ANSI/BiDi', async () => {
  const { refine } = setup(configured, async () => reply('a\u001b[31mb\u202ec'));
  assert.equal((await refine({ mode: 'promptify', rawInput: 'x', useModel: true })).output.startsWith('abc'), true);
});

test('endpoint validation: https anywhere, http only loopback/private, no credentials', () => {
  for (const ok of ['https://api.openai.com/v1/chat/completions', 'http://localhost:1234/v1/chat/completions', 'http://127.0.0.1:11434/x', 'http://10.1.2.3/x', 'http://[::1]:8080/x']) assert.ok(validateEndpoint(ok), ok);
  for (const bad of ['http://example.com/v1', 'ftp://localhost/x', 'file:///etc/passwd', 'http://user:pw@localhost/x', 'nonsense', 'http://8.8.8.8/x']) assert.equal(validateEndpoint(bad), null, bad);
});

test('rejected endpoint never triggers fetch', async () => {
  let calls = 0;
  const { refine } = setup({ ...configured, endpointUrl: 'http://example.com/v1/chat/completions' }, async () => { calls += 1; return reply('x'); });
  const r = await refine({ mode: 'promptify', rawInput: 'x', useModel: true });
  assert.equal(calls, 0); assert.equal(r.ok, false); assert.match(r.warning, /https/);
});

test('redirects are refused (redirect:error, 3xx, redirected flag)', async () => {
  const { refine } = setup(configured, async () => { throw new TypeError('fetch failed: redirect mode is set to error'); });
  assert.equal((await refine({ mode: 'promptify', rawInput: 'x', useModel: true })).ok, false);
  const r3 = setup(configured, async () => new Response('', { status: 302, headers: { location: 'http://evil.test/' } }));
  assert.equal((await r3.refine({ mode: 'promptify', rawInput: 'x', useModel: true })).ok, false);
  const redirected = reply('x');
  Object.defineProperty(redirected, 'redirected', { value: true });
  const r4 = setup(configured, async () => redirected);
  assert.match((await r4.refine({ mode: 'promptify', rawInput: 'x', useModel: true })).warning, /redirect/i);
});

test('default limits are 30s and 64 KiB', () => {
  assert.equal(TIMEOUT_MS, 30_000);
  assert.equal(MAX_RESPONSE_BYTES, 65_536);
});

test('timeout aborts a hung request', async () => {
  let aborted = false;
  const hang = (_u, init) => new Promise((_res, rej) => init.signal.addEventListener('abort', () => { aborted = true; rej(new DOMException('aborted', 'AbortError')); }));
  const { refine } = setup(configured, hang, { timeoutMs: 20 });
  const r = await refine({ mode: 'promptify', rawInput: 'x', useModel: true });
  assert.equal(aborted, true); assert.equal(r.ok, false); assert.match(r.warning, /timed out/);
});

test('streamed response over 64 KiB is cut off and rejected', async () => {
  let pulled = 0;
  let cancelled = false;
  const stream = new ReadableStream({
    pull(c) { pulled += 1; c.enqueue(new Uint8Array(16384).fill(97)); if (pulled > 50) c.close(); },
    cancel() { cancelled = true; },
  });
  const { refine } = setup(configured, async () => new Response(stream, { status: 200 }));
  const r = await refine({ mode: 'promptify', rawInput: 'x', useModel: true });
  assert.equal(r.ok, false); assert.match(r.warning, /64 KiB/);
  assert.ok(pulled < 20, 'stopped reading early'); assert.equal(cancelled, true);
  const big = setup(configured, async () => new Response('x', { status: 200, headers: { 'content-length': '999999' } }));
  assert.match((await big.refine({ mode: 'promptify', rawInput: 'x', useModel: true })).warning, /64 KiB/);
});

test('HTTP errors, bad JSON and empty content fall back to offline with a fixed message', async () => {
  for (const make of [() => new Response('boom', { status: 500 }), () => new Response('not json', { status: 200 }), () => reply('   ')]) {
    const { refine } = setup(configured, async () => make());
    const r = await refine({ mode: 'promptify', rawInput: 'x', useModel: true });
    assert.equal(r.ok, false); assert.equal(r.source, 'offline'); assert.ok(r.output);
  }
});

test('missing env var for apiKeyEnvVar fails closed without calling fetch', async () => {
  let calls = 0;
  const { refine } = setup({ ...configured, apiKeyEnvVar: 'PS_DEFINITELY_UNSET' }, async () => { calls += 1; return reply('x'); });
  const r = await refine({ mode: 'promptify', rawInput: 'x', useModel: true });
  assert.equal(calls, 0); assert.equal(r.ok, false); assert.match(r.warning, /PS_DEFINITELY_UNSET/);
});

test('get-state exposes catalog and endpoint status, never the API key', async () => {
  const { refine, state } = setup({ ...configured, apiKeyEnvVar: KEY_NAME }, async () => reply('out'));
  await refine({ mode: 'promptify', rawInput: 'x', useModel: true });
  const s = await state();
  assert.equal(s.modes.length, 4);
  assert.ok(s.modes.every((m) => m.bestWhen && m.skipWhen));
  assert.deepEqual(s.endpoint, { configured: true, model: 'qwen-test', endpointHost: '127.0.0.1:11434' });
  assert.equal(s.last.source, 'model');
  const dump = JSON.stringify(s);
  assert.ok(!dump.includes(KEY)); assert.ok(!dump.includes(KEY_NAME)); assert.ok(!/api.?key/i.test(Object.keys(s.endpoint).join()));
  const unconfigured = await setup({}, async () => reply('x')).state();
  assert.equal(unconfigured.endpoint.configured, false); assert.equal(unconfigured.last, null);
});

test('input validation: unknown mode, empty, oversized, too many quotes', async () => {
  const { refine } = setup({}, async () => reply('x'));
  assert.equal((await refine({ mode: 'nope', rawInput: 'x' })).ok, false);
  assert.equal((await refine({ mode: 'promptify', rawInput: '  ' })).ok, false);
  assert.equal((await refine({ mode: 'promptify', rawInput: 'a'.repeat(40000) })).ok, false);
  assert.equal((await refine({ mode: 'promptify', rawInput: 'x', quotes: Array.from({ length: 13 }, () => ({ snippet: 's' })) })).ok, false);
});

test('deactivate aborts an in-flight request and disposes handlers', async () => {
  let signal;
  const hang = (_u, init) => new Promise((_res, rej) => { signal = init.signal; init.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))); });
  const { orca, studio, refine } = setup(configured, hang);
  const pending = refine({ mode: 'promptify', rawInput: 'x', useModel: true });
  await new Promise((r) => setTimeout(r, 10));
  studio.deactivate();
  const r = await pending;
  assert.equal(signal.aborted, true); assert.equal(r.ok, false);
  assert.deepEqual(orca.disposed.sort(), [GET_STATE, REFINE].sort());
  assert.equal((await studio.refine({ mode: 'promptify', rawInput: 'x' })).ok, false);
  studio.deactivate();
});
