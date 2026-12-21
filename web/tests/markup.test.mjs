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

test('both routes show the test-token label above the fold', () => {
  for (const view of ['practice', 'receipts']) {
    const start = html.indexOf(`id="view-${view}"`);
    const eyebrow = html.slice(start, html.indexOf('</p>', html.indexOf('class="eyebrow"', start)));
    assert.match(eyebrow, /class="tag tag-test"[^>]*>(<i[^>]*><\/i>)?Test tokens on BSC testnet</, view);
  }
});

test('user-facing copy uses EURC and USDC, never the old token symbols', () => {
  const old = /\bmEUR\b|\btUSD\b|\bmUSD\b|\b(demo|mock|test) (EUR|USD)\b|\b(EUR|USD)\b/;
  const strings = (src) => [...src.matchAll(/'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g)].map((m) => m[0]);
  const visible = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, (tag) => (tag.match(/(?:content|aria-label|title)="[^"]*"/g) ?? []).join(' '));
  assert.doesNotMatch(visible, old, 'index.html');
  for (const f of ['auction.js', 'practice.js', 'receipts.js', 'evidence.js', 'money.js']) {
    const src = readFileSync(new URL(`js/${f}`, root), 'utf8').replace(/^\s*(\/\/|\/?\*).*$/gm, '');
    for (const s of strings(src)) assert.doesNotMatch(s, old, `${f}: ${s}`);
  }
  for (const doc of ['README.md', '../README.md']) assert.doesNotMatch(readFileSync(new URL(doc, root), 'utf8'), /\bmEUR\b|\btUSD\b|\bmUSD\b/, doc);
});

test('receipts and both READMEs say the tokens are demo labels with no monetary value', () => {
  assert.match(html, /receipt-warn">[^<]*not Circle assets, no monetary value/);
  assert.match(readFileSync(new URL('js/receipts.js', root), 'utf8'), /not real Circle assets, and have no monetary value/);
  for (const doc of ['README.md', '../README.md']) assert.match(readFileSync(new URL(doc, root), 'utf8'), /not real Circle assets[^.]*no monetary value/, doc);
});

test('only testnet explorer links are built', () => {
  for (const [file, src] of js) {
    for (const [url] of src.matchAll(/https?:\/\/[^\s'"`)]+/g)) assert.match(url, /^https:\/\/testnet\.bscscan\.com/, `${file}: ${url}`);
  }
});
