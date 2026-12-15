import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkResponse, maskSecrets, scanSecrets, stripUnsafe } from '../src/guard.mjs';

const SAMPLES = {
  sk: 'sk-' + 'A1'.repeat(10),
  ghp: 'ghp_' + 'b'.repeat(24),
  aiza: 'AIza' + 'c'.repeat(30),
  pem: '-----BEGIN RSA PRIVATE KEY-----',
  bearer: 'Bearer ' + 'd'.repeat(24) + '.x',
};

test('detects every documented secret pattern', () => {
  for (const [name, value] of Object.entries(SAMPLES)) assert.equal(scanSecrets('before ' + value + ' after').length, 1, name);
  assert.deepEqual(scanSecrets('plain text', 'sk-short'), []);
  assert.equal(scanSecrets('x', [SAMPLES.sk]).length, 1);
});

test('masks secrets with placeholders', () => {
  const masked = maskSecrets(Object.values(SAMPLES).join(' | '));
  assert.deepEqual(scanSecrets(masked), []);
  assert.match(masked, /REDACTED/);
});

test('strips ANSI, C0/C1 controls and BiDi overrides but keeps newlines/tabs', () => {
  const dirty = 'a\u001b[31mred\u001b[0m\u0007b\u0085c\u202ed\u2066e\u2069f\u0000\n\tg\r\nh';
  assert.equal(stripUnsafe(dirty), 'aredbcdef\n\tg\nh');
  assert.equal(stripUnsafe('\u001b]0;title\u0007ok'), 'ok');
});

test('rejects credential echoes in responses', () => {
  for (const value of Object.values(SAMPLES)) {
    const r = checkResponse('Here you go: ' + value);
    assert.equal(r.ok, false);
    assert.equal(r.output, '');
  }
  assert.equal(checkResponse('use hunter2hunter2', { apiKey: 'hunter2hunter2' }).ok, false);
  assert.equal(checkResponse('fine \u202e text').output, 'fine  text');
  assert.equal(checkResponse('fine').ok, true);
});
