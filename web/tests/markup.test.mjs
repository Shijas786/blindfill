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

test('every label[for] points at an id', () => {
  for (const [, id] of html.matchAll(/<label[^>]*\bfor="([^"]+)"/g)) assert.ok(ids.has(id), `label for=${id}`);
});

test('dashboard view contains no retired preview copy', () => {
  const dashboard = html
    .split('<!-- ============================== DASHBOARD ============================== -->')[1]
    .split('<!-- ============================== LIVE DESK ============================== -->')[0];
  const dashboardJs = readFileSync(new URL('js/dashboard.js', root), 'utf8');
  assert.match(dashboard, /id="view-dashboard"/);
  for (const source of [dashboard, dashboardJs]) assert.doesNotMatch(source, /mockup|veilpay|design preview|static/i);
});

test('dashboard role tabs control the labelled panel', () => {
  const dashboard = html
    .split('<!-- ============================== DASHBOARD ============================== -->')[1]
    .split('<!-- ============================== LIVE DESK ============================== -->')[0];
  const tabs = [...dashboard.matchAll(/<button\b[^>]*\brole="tab"[^>]*>/g)].map(([tab]) => tab);
  assert.equal(tabs.length, 4);
  for (const tab of tabs) assert.match(tab, /\baria-controls="role-panel"/);
  assert.match(dashboard, /id="role-panel" role="tabpanel" aria-labelledby="tab-supplier" tabindex="0"/);
});

test('the invoice desk styles and social preview ship with the app', () => {
  assert.match(html, /href="\.\/styles\/desk\.css"/);
  assert.match(html, /property="og:image" content="https:\/\/blindfill-invoices\.vercel\.app\/share\.png"/);
  const png = readFileSync(new URL('public/share.png', root));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
});

test('dashboard, live desk and docs identify BlindFill and the network', () => {
  assert.match(html, /Zama/i);
  assert.match(html, /BSC testnet/i);
  assert.match(html, /github\.com\/Shijas786\/blindfill/i);
  for (const id of ['live-root', 'dashboard-root', 'docs-contracts']) assert.ok(ids.has(id));
  for (const src of [html, ...js.map(([, src]) => src)]) assert.doesNotMatch(src, /\b(EURC|RFQ|Practice|dealer)\b/i);
  for (const doc of ['README.md', '../README.md']) {
    const content = readFileSync(new URL(doc, root), 'utf8');
    assert.match(content, /BSC|BNB Smart Chain/);
    assert.match(content, /testnet/i);
    assert.match(content, /cUSDCMock/);
    assert.doesNotMatch(content, /\bdemo\b|sandbox|simulation|mockup|Run live|Replay recorded/i);
  }
});

test('font licenses ship with the build without page links', () => {
  for (const file of ['OFL.txt', 'Fraunces-OFL.txt']) {
    assert.equal(readFileSync(new URL(`public/fonts/${file}`, root), 'utf8'), readFileSync(new URL(`fonts/${file}`, root), 'utf8'));
  }
  assert.doesNotMatch(html, /(Geist|Fraunces) license/i);
});

test('the workspace sidebar leaves the testnet disclosure to the footer', () => {
  const sidebar = html.match(/<aside class="dash-side"[\s\S]*?<\/aside>/)[0];
  assert.match(sidebar, /BlindFill workspace/);
  assert.doesNotMatch(sidebar, /BSC testnet|Test tokens only/i);
  assert.match(html, /<footer[^>]*>[\s\S]*BSC testnet · cUSDCMock test tokens only\.[\s\S]*<\/footer>/);
});

test('only testnet explorer links are built', () => {
  for (const [file, src] of js) {
    for (const [url] of src.matchAll(/https?:\/\/[^\s'"`)]+bscscan\.com/gi)) assert.equal(url, 'https://testnet.bscscan.com', file);
  }
});

test('top navigation stays product-first and exposes Docs and Contract links', () => {
  const nav = html.match(/<nav class="primary-nav"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? '';
  assert.match(nav, /data-route="dashboard"/);
  assert.match(nav, /data-route="live"/);
  assert.doesNotMatch(nav, /data-route="demo"|Demo|data-route="receipts"|Receipts/);
  assert.match(html, /href="#\/docs" data-route="docs"/);
  assert.match(html, /id="view-docs"/);
  assert.match(html, /id="docs-contracts"/);
  assert.match(html, /id="header-contract-link"[^>]*href="https:\/\/testnet\.bscscan\.com\/address\/0x[0-9a-fA-F]{40}"/);
  assert.match(html, /id="footer-contract-link"[^>]*href="https:\/\/testnet\.bscscan\.com\/address\/0x[0-9a-fA-F]{40}"/);
  assert.doesNotMatch(html, /Recorded demo · Test tokens with no monetary value/);
});

test('the homepage leads with wallet connection and lookup, without scripted controls', () => {
  assert.match(html, /<body data-view="dashboard">/);
  assert.match(html, /<section[^>]+id="view-dashboard"[^>]+aria-labelledby="dashboard-title">/);
  const cta = html.match(/<div class="hero-cta">([\s\S]*?)<\/div>/)?.[1] ?? '';
  assert.match(cta, /<button class="btn btn-primary" id="connect-dashboard"[^>]*>Connect wallet<\/button>\s*<a class="btn" href="#\/live">Open Live desk/);
  for (const source of [html, ...js.map(([, src]) => src)]) {
    assert.doesNotMatch(source, /Try demo|Run live|Replay recorded|Use test counterparties|sandbox|simulation|mockup|Brightside Furniture|Tenfold claim|Second pledge|#\/live\/(?:1|11)['"]/i);
  }
});

test('Docs separates the invoice fingerprint, amount, fee limit and refusal rights', () => {
  const table = html.match(/<h2 id="docs-privacy-title">[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/)?.[1];
  assert.ok(table);
  assert.match(table, /<td>Invoice fingerprint[^<]*<\/td><td>[^<]*not stored onchain<\/td><td>Supplier only;[^<]*Lenders and auditors cannot read the invoice number/);
  assert.match(table, /<td>Invoice amount<\/td><td>[^<]*<\/td><td>Supplier, invited lenders after acceptance, optional auditor after funding/);
  assert.match(table, /<td>Supplier’s fee limit<\/td><td>[^<]*<\/td><td>Supplier only<\/td>/);
  assert.match(table, /<td>Refusal reason[^<]*<\/td><td>[^<]*<\/td><td>Supplier and customer; the public sees only “Refused”/);
});
