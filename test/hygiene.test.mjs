import assert from 'node:assert/strict';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

const root = new URL('../', import.meta.url).pathname;

async function files(dir) {
  const out = [];
  for (const name of await readdir(dir)) {
    if (name === '.git' || name === 'node_modules') continue;
    const p = join(dir, name);
    if ((await stat(p)).isDirectory()) out.push(...await files(p));
    else out.push(p);
  }
  return out;
}

// Patterns are assembled from pieces so this file does not match itself.
const forbidden = [
  ['tailnet IPv4', new RegExp('\\b100\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\b')],
  ['LAN IPv4', new RegExp('\\b192' + '\\.168\\.')],
  ['home path', new RegExp('/home' + '/pi')],
  ['private host', new RegExp('\\b(' + ['at' + 'las', 'bee' + 'link', 'ax' + 'iom', 'sol' + 'agin'].join('|') + ')\\b', 'i')],
  ['secret literal', /\bsk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}/],
];

test('open-source hygiene: no private IPs, hosts, home paths or secret literals', async () => {
  const all = await files(root);
  assert.ok(all.length >= 10);
  for (const file of all) {
    if (file.endsWith('.png')) continue;
    const text = await readFile(file, 'utf8');
    // Test fixtures build their secrets at runtime, so no literal may match.
    for (const [name, re] of forbidden) assert.equal(re.test(text), false, `${name} in ${file}`);
  }
});

test('package ships license, icon (256x256 RGBA PNG < 256 KB) and README notice', async () => {
  assert.match(await readFile(join(root, 'LICENSE'), 'utf8'), /^MIT License[\s\S]*Copyright \(c\) 2026/);
  const png = await readFile(join(root, 'icon.png'));
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal(png.readUInt32BE(16), 256);
  assert.equal(png.readUInt32BE(20), 256);
  assert.equal(png[25], 6);
  assert.ok(png.length < 256 * 1024);
  assert.match(await readFile(join(root, 'README.md'), 'utf8'), /MIT/);
});

test('plugin source has no write/exec capability surface', async () => {
  for (const file of (await files(root)).filter((f) => f.endsWith('.mjs') && !f.includes('/test/'))) {
    const text = await readFile(file, 'utf8');
    assert.doesNotMatch(text, /child_process|node:fs|writeFile|eval\s*\(|new Function|\bimport\s*\(/, file);
  }
});
