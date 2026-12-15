// Pure secret/credential guard. No I/O.

export const SECRET_PATTERNS = Object.freeze([
  { label: 'API key (sk-)', source: 'sk-[A-Za-z0-9]{16,}' },
  { label: 'GitHub token (ghp_)', source: 'ghp_[A-Za-z0-9]{20,}' },
  { label: 'Google API key (AIza)', source: 'AIza[0-9A-Za-z_-]{20,}' },
  { label: 'Private key block', source: '-----BEGIN [A-Z ]*PRIVATE KEY-----' },
  { label: 'Bearer token', source: 'Bearer [A-Za-z0-9._-]{20,}' },
]);

function patterns(flags = 'g') {
  return SECRET_PATTERNS.map((p) => ({ label: p.label, re: new RegExp(p.source, flags) }));
}

/** Returns the unique labels of secret patterns found in the given texts. */
export function scanSecrets(...texts) {
  const found = new Set();
  for (const text of texts.flat()) {
    if (typeof text !== 'string') continue;
    for (const { label, re } of patterns('')) if (re.test(text)) found.add(label);
  }
  return [...found];
}

/** Replaces secret-looking substrings with a fixed placeholder. */
export function maskSecrets(text) {
  let out = String(text ?? '');
  for (const { label, re } of patterns('g')) out = out.replace(re, `[REDACTED ${label}]`);
  return out;
}

// ANSI CSI / OSC sequences, then remaining C0/C1 controls (keeping \n and \t), then BiDi controls.
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u009b[0-?]*[ -/]*[@-~]/g;
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const BIDI = /[\u202a-\u202e\u2066-\u2069]/g;

/** Strips ANSI sequences, C0/C1 control characters and Unicode BiDi overrides. */
export function stripUnsafe(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').replace(ANSI, '').replace(CONTROLS, '').replace(BIDI, '');
}

/**
 * Checks a model response. Rejects credential echoes: any secret pattern, the
 * configured API key itself, or a secret-looking token that was in the input.
 * Returns { ok, output, reason }.
 */
export function checkResponse(response, { apiKey = '', sent = [] } = {}) {
  const output = stripUnsafe(response);
  if (scanSecrets(output).length) return { ok: false, output: '', reason: 'Model response contained a credential-like string and was rejected.' };
  if (apiKey && output.includes(apiKey)) return { ok: false, output: '', reason: 'Model response echoed the API key and was rejected.' };
  for (const text of sent) {
    for (const { re } of patterns('g')) {
      for (const match of String(text).matchAll(re)) {
        if (output.includes(match[0])) return { ok: false, output: '', reason: 'Model response echoed a secret from the input and was rejected.' };
      }
    }
  }
  return { ok: true, output, reason: '' };
}

export const SECRET_WARNING = 'Secret-like content detected in your input or quotes. Model transmission was blocked; the offline builder ran with masked placeholders.';
