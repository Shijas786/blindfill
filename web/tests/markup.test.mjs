import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const html = readFileSync(new URL('index.html', root), 'utf8');
const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const js = readdirSync(new URL('js/', root)).filter((f) => f.endsWith('.js')).map((f) => [f, readFileSync(new URL(`js/${f}`, root), 'utf8')]);

test('every #id the scripts query exists exactly once in index.html', () => {
  for (const [file, src] of js) {
    for (const [, id] of src.matchAll(/\$\('#([\w-]+)'\)/g)) assert.ok(ids.has(id), `${file} queries missing #${id}`);
  }
  const all = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(all.length, new Set(all).size, 'duplicate ids in index.html');
});

test('radio groups the scripts read are present', () => {
  for (const name of ['mode', 'scenario', 'role']) assert.match(html, new RegExp(`name="${name}"`));
  assert.equal((html.match(/name="role"/g) ?? []).length, 4);
});

test('every label[for] points at an id', () => {
  for (const [, id] of html.matchAll(/<label[^>]*\bfor="([^"]+)"/g)) assert.ok(ids.has(id), `label for=${id}`);
});

test('only testnet explorer links are built', () => {
  for (const [file, src] of js) {
    for (const [url] of src.matchAll(/https?:\/\/[^\s'"`)]+/g)) assert.match(url, /^https:\/\/testnet\.bscscan\.com/, `${file}: ${url}`);
  }
});
