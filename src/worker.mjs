// Prompt Studio trusted worker: offline builders + hardened BYO OpenAI-compatible client.
import { MODES, MODE_IDS, MAX_INPUT_BYTES, modeCatalog, modelMessages, runOffline } from './modes.mjs';
import { normalizeQuotes, appendQuotes, byteLength } from './quotes.mjs';
import { SECRET_WARNING, checkResponse, maskSecrets, scanSecrets, stripUnsafe } from './guard.mjs';

export const GET_STATE = 'prompt-studio-get-state';
export const REFINE = 'prompt-studio-refine';
export const TIMEOUT_MS = 30_000;
export const MAX_RESPONSE_BYTES = 65_536;

class ModelError extends Error {}

/** Returns a URL for allowed endpoints, else null. http only for loopback/private hosts. */
export function validateEndpoint(value) {
  let url;
  try { url = new URL(String(value)); } catch { return null; }
  if (url.username || url.password) return null;
  if (url.protocol === 'https:') return url;
  if (url.protocol !== 'http:') return null;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const private4 = /^(?:127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+)$/;
  const ok = host === 'localhost' || host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || private4.test(host);
  return ok ? url : null;
}

async function readCapped(response, maxBytes, controller) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) { controller.abort(); throw new ModelError('Model response exceeded the 64 KiB limit.'); }
  const chunks = [];
  let total = 0;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) { controller.abort(); try { await reader.cancel(); } catch { /* ignore */ } throw new ModelError('Model response exceeded the 64 KiB limit.'); }
      chunks.push(value);
    }
  } else {
    const value = new Uint8Array(await response.arrayBuffer());
    if (value.byteLength > maxBytes) throw new ModelError('Model response exceeded the 64 KiB limit.');
    chunks.push(value);
  }
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let offset = 0;
  for (const c of chunks) { all.set(c, offset); offset += c.byteLength; }
  return new TextDecoder('utf-8').decode(all);
}

export function createPromptStudio({ orca, fetchImpl = globalThis.fetch, env = process.env, timeoutMs = TIMEOUT_MS, maxBytes = MAX_RESPONSE_BYTES } = {}) {
  if (!orca?.panels) throw new TypeError('createPromptStudio requires the orca worker host');
  let disposed = false;
  let inflight = null;
  let last = null;
  let disposers = [];

  async function readSettings() {
    try {
      const res = await orca.host.call('settings.get', {});
      const s = res?.settings ?? {};
      const str = (v) => (typeof v === 'string' ? v.trim() : '');
      return { endpointUrl: str(s.endpointUrl), model: str(s.model), apiKeyEnvVar: str(s.apiKeyEnvVar) };
    } catch {
      return { endpointUrl: '', model: '', apiKeyEnvVar: '' };
    }
  }

  const endpointInfo = (cfg) => {
    const url = cfg.endpointUrl && cfg.model ? validateEndpoint(cfg.endpointUrl) : null;
    return { configured: Boolean(url), model: cfg.model, endpointHost: url ? url.host : '' };
  };

  async function getState() {
    const cfg = await readSettings();
    return { modes: modeCatalog(), endpoint: endpointInfo(cfg), last };
  }

  async function callModel(cfg, url, mode, rawInput, quotes) {
    let apiKey = '';
    if (cfg.apiKeyEnvVar) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(cfg.apiKeyEnvVar)) throw new ModelError('apiKeyEnvVar is not a valid environment variable name.');
      apiKey = env[cfg.apiKeyEnvVar] ?? '';
      if (!apiKey) throw new ModelError(`Environment variable ${cfg.apiKeyEnvVar} is not set.`);
      if (!/^[\x21-\x7e]+$/.test(apiKey)) throw new ModelError('API key from the environment has invalid characters.');
    }
    const controller = new AbortController();
    inflight?.abort();
    inflight = controller;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    const messages = modelMessages(mode, rawInput, quotes);
    try {
      const headers = { 'content-type': 'application/json', accept: 'application/json' };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;
      const response = await fetchImpl(url.href, {
        method: 'POST', headers, redirect: 'error', signal: controller.signal,
        body: JSON.stringify({ model: cfg.model, messages, temperature: 0.2, stream: false }),
      });
      if (response.redirected || (response.status >= 300 && response.status < 400)) throw new ModelError('Endpoint redirect refused.');
      if (!response.ok) throw new ModelError(`Endpoint returned HTTP ${response.status}.`);
      const text = await readCapped(response, maxBytes, controller);
      let content;
      try { content = JSON.parse(text)?.choices?.[0]?.message?.content; } catch { throw new ModelError('Model response was not valid JSON.'); }
      if (typeof content !== 'string' || !content.trim()) throw new ModelError('Model response had no message content.');
      const checked = checkResponse(content, { apiKey, sent: [rawInput, ...quotes.map((q) => q.snippet)] });
      if (!checked.ok) throw new ModelError(checked.reason);
      return checked.output.trim();
    } catch (err) {
      if (err instanceof ModelError) throw err;
      if (disposed) throw new ModelError('Prompt Studio was shut down.');
      if (timedOut) throw new ModelError('Model request timed out after 30 seconds.');
      if (controller.signal.aborted) throw new ModelError('Model request was cancelled.');
      throw new ModelError('Could not reach the model endpoint.');
    } finally {
      clearTimeout(timer);
      if (inflight === controller) inflight = null;
    }
  }

  async function refine(params) {
    const mode = params?.mode;
    const base = { mode, source: 'offline', output: '' };
    if (disposed) return { ...base, ok: false, warning: 'Prompt Studio was shut down.' };
    if (!MODE_IDS.includes(mode)) return { ...base, ok: false, warning: 'Unknown mode.' };
    const rawInput = typeof params.rawInput === 'string' ? stripUnsafe(params.rawInput) : '';
    if (!rawInput.trim()) return { ...base, ok: false, warning: 'Enter some text first.' };
    if (byteLength(rawInput) > MAX_INPUT_BYTES) return { ...base, ok: false, warning: 'Input is too large (32 KiB max).' };
    let quotes;
    try { quotes = normalizeQuotes(params.quotes); } catch (err) { return { ...base, ok: false, warning: err.message }; }

    const offline = () => runOffline(mode, rawInput, quotes.map((q) => ({ ...q, label: maskSecrets(q.label), snippet: maskSecrets(q.snippet) })));
    let result;
    const secrets = scanSecrets(rawInput, quotes.map((q) => q.snippet));
    const cfg = params.useModel === true ? await readSettings() : null;
    if (!cfg || !cfg.endpointUrl || !cfg.model) {
      let warning = '';
      if (secrets.length) warning = params.useModel === true ? SECRET_WARNING : 'Secret-like content was masked in the offline output.';
      else if (params.useModel === true) warning = 'No model configured; used the offline builder. Set one in Settings → Plugins → Prompt Studio.';
      result = { ok: true, source: 'offline', output: offline(), mode, warning };
    } else if (secrets.length) {
      result = { ok: true, source: 'offline', output: offline(), mode, warning: SECRET_WARNING };
    } else {
      const url = validateEndpoint(cfg.endpointUrl);
      try {
        if (!url) throw new ModelError('Endpoint URL must be https://, or http:// for loopback/private hosts only.');
        let output = await callModel(cfg, url, mode, rawInput, quotes);
        output = appendQuotes(output, quotes);
        result = { ok: true, source: 'model', output, mode, warning: '', model: cfg.model };
      } catch (err) {
        const message = err instanceof ModelError ? err.message : 'Model call failed.';
        result = { ok: false, source: 'offline', output: offline(), mode, warning: `${message} Showing the offline result instead.` };
      }
    }
    if (!disposed) last = result;
    return result;
  }

  function activate() {
    disposers.push(orca.panels.handle(GET_STATE, () => getState()));
    disposers.push(orca.panels.handle(REFINE, (params) => refine(params)));
    if (typeof orca.commands?.register === 'function') {
      try {
        const d = orca.commands.register('prompt-studio.open', () => ({ ok: true }));
        if (d) disposers.push(d);
      } catch { /* optional host method */ }
    }
  }

  function deactivate() {
    disposed = true;
    inflight?.abort();
    inflight = null;
    for (const d of disposers) { try { (typeof d === 'function' ? d : d?.dispose)?.call(d); } catch { /* ignore */ } }
    disposers = [];
  }

  return { activate, deactivate, getState, refine, MODES };
}
