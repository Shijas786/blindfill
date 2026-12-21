// Offline regression tests for the live desk and published examples in receipts.js.
// A tiny DOM double plus chain/wallet doubles; no network, wallet, browser or dependencies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeVerification } from '../js/evidence.js';

// ------------------------------------------------------------------ DOM double

class FakeNode {
  parentNode = null;
  get isConnected() {
    let n = this;
    while (n.parentNode) n = n.parentNode;
    return n === globalThis.document?.root;
  }
}
class FakeText extends FakeNode {
  constructor(t) { super(); this.data = String(t); }
  get textContent() { return this.data; }
}
class FakeEl extends FakeNode {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.childNodes = [];
    this.attrs = {};
    this.dataset = {};
    this.listeners = {};
    this.className = '';
    this.value = '';
    this.disabled = false;
  }
  get id() { return this.attrs.id ?? ''; }
  get children() { return this.childNodes.filter((n) => n instanceof FakeEl); }
  get childElementCount() { return this.children.length; }
  get firstChild() { return this.childNodes[0] ?? null; }
  setAttribute(k, v) { if (k === 'class') this.className = String(v); else this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  append(...nodes) {
    for (const n of nodes) {
      const node = n instanceof FakeNode ? n : new FakeText(n);
      if (node.parentNode) node.parentNode.childNodes = node.parentNode.childNodes.filter((c) => c !== node);
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }
  replaceChildren(...nodes) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v) { this.replaceChildren(...(v === '' || v == null ? [] : [String(v)])); }
  set innerHTML(v) { this.replaceChildren(); this.html = v; }
  addEventListener(t, f) { (this.listeners[t] ??= []).push(f); }
  dispatchEvent(e) { for (const f of this.listeners[e.type] ?? []) f({ preventDefault() {}, target: this, ...e }); }
  click() { if (!this.disabled) this.dispatchEvent({ type: 'click' }); }
  focus() { globalThis.document.activeElement = this; }
  scrollIntoView() {}
  matches(compound) {
    const m = /^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i.exec(compound);
    if (!m) throw new Error(`unsupported selector ${compound}`);
    if (m[1] && m[1].toUpperCase() !== this.tagName) return false;
    const classes = this.className.split(/\s+/);
    for (const [, kind, name] of m[2].matchAll(/([.#])([\w-]+)/g)) {
      if (kind === '#' ? this.id !== name : !classes.includes(name)) return false;
    }
    return true;
  }
  querySelectorAll(sel) {
    const parts = sel.trim().split(/\s+/);
    const out = [];
    const walk = (el, ancestors) => {
      for (const c of el.children) {
        const chain = [...ancestors, c];
        if (c.matches(parts.at(-1))) {
          let i = parts.length - 2;
          for (let j = chain.length - 2; j >= 0 && i >= 0; j--) if (chain[j].matches(parts[i])) i--;
          if (i < 0) out.push(c);
        }
        walk(c, chain);
      }
    };
    walk(this, []);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}

function makeDocument() {
  const root = new FakeEl('html');
  const doc = {
    root,
    hidden: false,
    activeElement: null,
    listeners: {},
    createElement: (tag) => new FakeEl(tag),
    querySelector: (s) => root.querySelector(s),
    querySelectorAll: (s) => root.querySelectorAll(s),
    addEventListener(t, f) { (doc.listeners[t] ??= []).push(f); },
    dispatch(t) { for (const f of doc.listeners[t] ?? []) f({ type: t }); },
  };
  const el = (tag, id) => { const e = new FakeEl(tag); e.setAttribute('id', id); root.append(e); return e; };
  el('p', 'adapter-status');
  el('button', 'evidence-retry');
  el('div', 'deploy-root');
  el('div', 'evidence-root');
  el('div', 'live-root');
  return doc;
}

const store = new Map();
globalThis.Node = FakeNode;
globalThis.sessionStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const { initReceipts } = await import('../js/receipts.js');

// ------------------------------------------------------------------ chain and wallet doubles

const M = '0x1111111111111111111111111111111111111111';
const D1 = '0x2222222222222222222222222222222222222222';
const D2 = '0x3333333333333333333333333333333333333333';
const D3 = '0x4444444444444444444444444444444444444444';
const X = '0x5555555555555555555555555555555555555555';
const HASH = `0x${'ab'.repeat(32)}`;
const NOW = 1_800_000_000;
const evidence = JSON.parse(readFileSync(new URL('../evidence.json', import.meta.url), 'utf8'));

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const tick = () => new Promise((r) => realSetTimeout(r, 0));
// Every desk timer is tracked so tests can fire one on purpose instead of sleeping past it.
// Timers outlive each test's page; unref them so the test process can exit.
const pendingTimers = new Map();
globalThis.setTimeout = (fn, ms, ...args) => {
  const t = realSetTimeout(() => { pendingTimers.delete(t); fn(...args); }, ms);
  t.unref?.();
  pendingTimers.set(t, { fn, ms, args });
  return t;
};
globalThis.clearTimeout = (t) => { pendingTimers.delete(t); realClearTimeout(t); };
function fireTimer(t) {
  const entry = pendingTimers.get(t);
  assert.ok(entry, 'timer is still pending');
  globalThis.clearTimeout(t);
  entry.fn(...entry.args);
}
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await tick(); };
// Waits on an observable condition, counted in event-loop turns rather than wall-clock time.
async function until(cond, what, turns = 200) {
  for (let i = 0; i < turns; i++) {
    if (cond()) return;
    await tick();
  }
  assert.fail(`never observed: ${what}`);
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

const orderAt = (over = {}) => ({
  orderId: '7', stage: 'Open', merchant: M, dealers: [D1, D2, D3], bidAt: [0, 0, 0], bids: 0,
  bidDeadline: NOW + 600, closedAt: 0, winner: null, role: 'dealer1', chainTime: NOW, ...over,
});

function fakeChain(address, over = {}) {
  const calls = { readOrder: 0, openOrder: 0, placeBid: 0, closeOrder: 0, readMyBalances: 0, readMyReceipt: 0, verify: 0 };
  const listeners = new Set();
  const chain = {
    addr: address,
    calls,
    order: orderAt(),
    records: evidence.records,
    getEvidence: async () => chain.records,
    getDeployment: () => evidence.deployment,
    hasInjectedWallet: () => true,
    connectWallet: async () => ({ address: chain.addr }),
    connectedAddress: () => chain.addr,
    disconnectWallet() { chain.addr = null; },
    onWalletChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    errorMessage: (e) => String(e?.message ?? e),
    async readOrder(id) {
      calls.readOrder++;
      const o = typeof chain.order === 'function' ? await chain.order(id) : chain.order;
      return o ? { ...o, orderId: String(id) } : o;
    },
    async readMyBalances() { calls.readMyBalances++; return { usd: 1_000_000n, eur: 1_000_000n }; },
    async readMyReceipt() { calls.readMyReceipt++; return { role: 'observer' }; },
    async openOrder() { calls.openOrder++; return { hash: HASH, orderId: '42', bidDeadline: NOW + 900 }; },
    async placeBid() { calls.placeBid++; return { hash: HASH }; },
    async closeOrder() { calls.closeOrder++; return { hash: HASH }; },
    async settleOrder() { return { hash: HASH, winner: 1 }; },
    async expireOrder() { return { hash: HASH }; },
    async verifyEvidence() { calls.verify++; return { ok: true, checks: [] }; },
    ...over,
  };
  return chain;
}

function fakeWallet(chain) {
  const subs = new Set();
  const w = {
    state: { status: chain.addr ? 'connected' : 'idle', address: chain.addr, message: '' },
    available: () => true,
    usesReown: () => false,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    emit(patch) { w.state = { ...w.state, ...patch }; for (const fn of [...subs]) fn(w.state); },
    async connect() { return null; },
    async disconnect() { chain.addr = null; w.emit({ status: 'idle', address: null }); },
    switchTo(address) { chain.addr = address; w.emit({ status: 'connected', address }); },
    reconnectSame() { const a = chain.addr; w.emit({ status: 'connecting' }); w.emit({ status: 'connected', address: a }); },
  };
  return w;
}

async function mount({ address = D1, chain: over = {}, pollMs = 60_000, clockMs = NOW * 1000 } = {}) {
  globalThis.document = makeDocument();
  globalThis.window = { listeners: {}, addEventListener(t, f) { (this.listeners[t] ??= []).push(f); }, dispatch(t) { for (const f of this.listeners[t] ?? []) f({ type: t }); } };
  store.clear();
  const chain = fakeChain(address, over);
  const wallet = fakeWallet(chain);
  const clock = { ms: clockMs };
  const receipts = initReceipts(wallet, { pollMs, clock: () => clock.ms, loadChain: async () => chain });
  receipts.show();
  await flush();
  const $ = (s) => document.querySelector(s);
  const live = () => $('#live-root');
  const text = (el = live()) => el.textContent;
  const button = (label, el = live()) => el.querySelectorAll('button').find((b) => b.textContent.includes(label));
  const log = () => live().querySelector('ol.live-log');
  const orderInput = () => live().querySelectorAll('input').find((i) => i.id.startsWith('order-'));
  async function lookup(id = '7') {
    const input = orderInput();
    input.value = id;
    input.dispatchEvent({ type: 'input' });
    button('Look up').click();
    await flush();
  }
  return { chain, wallet, clock, $, live, text, button, log, orderInput, lookup };
}

// ------------------------------------------------------------------ published examples

test('published examples are labelled as examples and a malformed one is isolated', async () => {
  const t = await mount({ chain: { records: [evidence.records[0], null, 'garbage'] } });
  const status = t.$('#adapter-status').textContent;
  assert.match(status, /3 published example orders/);
  assert.match(status, /not live history/);
  const root = t.$('#evidence-root');
  assert.match(root.textContent, /Published examples, not live history/);
  assert.equal(root.querySelectorAll('li.ev-card').length, 3);
  assert.equal(root.querySelectorAll('li.is-malformed').length, 2);
  assert.match(root.textContent, /Filled/, 'the good example still renders');
});

test('Refresh re-reads evidence only and keeps the desk, its active order and log', async () => {
  const t = await mount();
  await t.lookup('7');
  t.button('Encrypt & bid').click();
  await flush();
  assert.match(t.log().textContent, /Enter a price/);
  const panel = t.live().firstChild;
  const reads = t.chain.calls.readOrder;
  t.$('#evidence-retry').click();
  await flush();
  assert.equal(t.live().firstChild, panel, 'desk was not rebuilt');
  assert.match(t.log().textContent, /Enter a price/);
  assert.equal(t.orderInput().value, '7');
  assert.match(t.text(), /Order ID7/);
  assert.equal(t.chain.calls.readOrder, reads, 'refresh did not touch the order');
});

test('verification: unavailable is Not confirmed with Retry, explicit mismatch is Failed', async () => {
  let next = { ok: false, unavailable: true, error: 'RPC unreachable', checks: [{ label: 'Deployment is published', ok: true }] };
  const t = await mount({ chain: { verifyEvidence: async () => next } });
  const card = t.$('#evidence-root').querySelector('li.ev-card');
  t.button('Verify against chain', card).click();
  await flush();
  const out = card.querySelector('.verify-out');
  assert.equal(out.dataset.state, 'unknown');
  assert.match(out.textContent, /^Not confirmed/);
  assert.doesNotMatch(out.textContent, /Failed/);
  assert.ok(t.button('Retry', card));
  next = { ok: false, error: 'Order merchant matches', checks: [{ label: 'Order merchant matches', ok: false }] };
  t.button('Retry', card).click();
  await flush();
  assert.equal(out.dataset.state, 'failed');
  assert.match(out.textContent, /^Failed/);
});

test('verification checks collapse behind a one-line summary, open when failed', async () => {
  let next = { ok: true, checks: [{ label: 'A', ok: true }, { label: 'B', ok: true }] };
  const t = await mount({ chain: { verifyEvidence: async () => next } });
  const card = t.$('#evidence-root').querySelector('li.ev-card');
  t.button('Verify against chain', card).click();
  await flush();
  let out = card.querySelector('.verify-out');
  assert.equal(out.dataset.state, 'verified');
  let det = out.querySelector('details.checks-details');
  assert.ok(det, 'checks are wrapped in a details element');
  assert.equal(det.getAttribute('open'), null, 'collapsed when verified');
  assert.match(det.querySelector('summary').textContent, /All 2 checks passed/);
  next = { ok: false, error: 'Order merchant matches', checks: [{ label: 'A', ok: true }, { label: 'B', ok: false }] };
  t.button('Verify again', card).click();
  await flush();
  out = card.querySelector('.verify-out');
  det = out.querySelector('details.checks-details');
  assert.equal(det.getAttribute('open'), '', 'open when failed');
  assert.match(det.querySelector('summary').textContent, /1 of 2 checks failed/);
});

test('published deployment labels each hex link pair', async () => {
  const t = await mount();
  const deploy = t.$('#deploy-root');
  assert.match(deploy.textContent, /Contract/);
  assert.match(deploy.textContent, /Deploy tx/);
  const pairs = deploy.querySelectorAll('.pair');
  assert.equal(pairs.length, 3, 'one pair per contract');
  for (const pair of pairs) {
    const items = pair.querySelectorAll('.pair-item');
    assert.equal(items.length, 2, 'a contract link and a deploy-tx link');
    assert.equal(items[0].querySelector('.pair-k').textContent, 'Contract');
    assert.equal(items[1].querySelector('.pair-k').textContent, 'Deploy tx');
    for (const item of items) assert.ok(item.querySelector('a.hash'), 'every item links');
  }
});

test('one-click chips look up the published orders', async () => {
  const t = await mount();
  t.button('Inspect Order 3').click();
  await flush();
  assert.equal(t.orderInput().value, '3');
  assert.match(t.text(), /Order ID3/);
  t.button('Inspect Order 2').click();
  await flush();
  assert.equal(t.orderInput().value, '2');
  assert.match(t.text(), /Order ID2/);
});

test('normalizeVerification keeps unavailable apart from mismatch', () => {
  assert.equal(normalizeVerification({ ok: false, unavailable: true }).state, 'unknown');
  assert.equal(normalizeVerification({ ok: true, unavailable: true }).state, 'unknown');
  assert.equal(normalizeVerification({ ok: false, error: 'x' }).state, 'failed');
  assert.equal(normalizeVerification({ ok: true, checks: [] }).state, 'verified');
});

// ------------------------------------------------------------------ open preflight

function fillOpen(t, cap = '109.00') {
  const inputs = t.live().querySelectorAll('input');
  const byPrefix = (p) => inputs.find((i) => i.id.startsWith(p));
  byPrefix('d1-').value = D1;
  byPrefix('d2-').value = D2;
  byPrefix('d3-').value = D3;
  byPrefix('cap-').value = cap;
}

test('Open: short USDC balance fails closed after explaining the signature', async () => {
  const t = await mount({ address: M, chain: { readMyBalances: async () => ({ usd: 5_000n, eur: 0n }) } });
  fillOpen(t);
  t.button('Encrypt cap & open').click();
  await flush();
  const log = t.log().textContent;
  assert.equal(t.chain.calls.openOrder, 0);
  assert.match(log, /private decryption signature.*not a transaction/);
  assert.match(log, /\$50\.00 USDC, short of the \$109\.00 USDC this needs by \$59\.00 USDC/);
  assert.match(log, /Nothing was sent/);
  assert.ok(log.indexOf('signature') < log.indexOf('short'), 'signature explained first');
  assert.equal(t.button('Encrypt cap & open').disabled, false);
});

test('Open: a balance read error fails closed with a useful message', async () => {
  const t = await mount({ address: M, chain: { readMyBalances: async () => { throw new Error('User rejected the signature'); } } });
  fillOpen(t);
  t.button('Encrypt cap & open').click();
  await flush();
  assert.equal(t.chain.calls.openOrder, 0);
  assert.match(t.log().textContent, /Could not check your USDC balance privately \(User rejected the signature\)\. Nothing was sent/);
});

test('Open: large caps are allowed (no faucet cap), success says submitted not funded, one open at a time', async () => {
  const gate = deferred();
  const t = await mount({
    address: M,
    chain: { readMyBalances: async () => ({ usd: 5_000_000n, eur: 0n }), openOrder: async () => { t.chain.calls.openOrder++; await gate.promise; return { hash: HASH, orderId: '42' }; } },
  });
  fillOpen(t, '999.99');
  const go = t.button('Encrypt cap & open');
  go.click();
  go.click();
  await flush();
  assert.equal(t.chain.calls.openOrder, 1);
  assert.equal(t.button('Opening').disabled, true);
  assert.match(t.live().querySelector('.my-orders').textContent, /Opening an order/);
  gate.resolve();
  await flush();
  assert.equal(t.chain.calls.openOrder, 1);
  const log = t.log().textContent;
  assert.match(log, /Order 42 submitted and confirmed\. Submitted does not mean funded/);
  const refs = t.live().querySelector('.my-orders');
  assert.match(refs.textContent, /Order 42/);
  assert.ok(refs.querySelectorAll('a').some((a) => a.getAttribute('href') === `https://testnet.bscscan.com/tx/${HASH}`));
  assert.match(t.text(), /Check my escrow privately/, 'new order loaded for an immediate private check');
  const saved = [...store.values()].join('');
  assert.match(saved, /"orderId":"42"/);
  assert.doesNotMatch(saved, /999|5000000|maxPrice|budget/, 'no private values in storage');
});

test('Open: a pending open survives re-renders for its account and its result is kept as a reference', async () => {
  const gate = deferred();
  const t = await mount({ address: M, chain: { openOrder: async () => { t.chain.calls.openOrder++; await gate.promise; return { hash: HASH, orderId: '43' }; } } });
  fillOpen(t);
  t.button('Encrypt cap & open').click();
  await flush();
  t.wallet.switchTo(X);
  await flush();
  assert.equal(t.button('Encrypt cap & open').disabled, false, 'another account is not blocked');
  t.wallet.switchTo(M);
  await flush();
  assert.equal(t.button('Opening').disabled, true, 'pending open survives a re-render');
  t.button('Opening').click();
  gate.resolve();
  await flush();
  assert.equal(t.chain.calls.openOrder, 1);
  assert.match(t.live().querySelector('.my-orders').textContent, /Order 43opened/);
  assert.doesNotMatch(t.log().textContent, /Order 43/, 'lines from the earlier session stay out of the new log');
});

test('Open: references are kept per account across reconnects', async () => {
  const t = await mount({ address: M });
  fillOpen(t);
  t.button('Encrypt cap & open').click();
  await flush();
  assert.match(t.live().querySelector('.my-orders').textContent, /Order 42/);
  t.wallet.switchTo(X);
  await flush();
  assert.doesNotMatch(t.text(), /Order 42 · opened|Order 42opened/);
  assert.equal(t.live().querySelector('.my-orders').textContent, '');
  await t.wallet.disconnect();
  await flush();
  t.wallet.switchTo(M);
  await flush();
  assert.match(t.live().querySelector('.my-orders').textContent, /Order 42opened/);
});

test('Open: a same-address reconnect during the preflight blocks sending', async () => {
  const gate = deferred();
  const t = await mount({ address: M, chain: { readMyBalances: () => gate.promise } });
  fillOpen(t);
  t.button('Encrypt cap & open').click();
  await flush();
  t.wallet.reconnectSame();
  await flush();
  gate.resolve({ usd: 1_000_000n, eur: 0n });
  await flush();
  assert.equal(t.chain.calls.openOrder, 0);
  assert.doesNotMatch(t.log().textContent, /Open request/, 'stale lines do not render in the new session');
});

// ------------------------------------------------------------------ bid, close and fresh-order preflight

test('Bid: checks EURC privately, then re-reads the order and refuses after the chain deadline', async () => {
  const t = await mount();
  await t.lookup('7');
  t.live().querySelector('input.ask').value = '108.50';
  t.chain.order = orderAt({ chainTime: NOW + 700 });
  t.button('Encrypt & bid').click();
  await flush();
  assert.equal(t.chain.calls.readMyBalances, 1);
  assert.equal(t.chain.calls.placeBid, 0);
  assert.match(t.log().textContent, /deadline has passed by chain time\. Nothing was sent/);
  assert.equal(t.button('Encrypt & bid').disabled, true, 're-rendered against the fresh order');
});

test('Bid: short EURC is refused; success is submitted, not funded; duplicate clicks send once', async () => {
  const t = await mount({ chain: { readMyBalances: async () => ({ usd: 0n, eur: 9_999n }) } });
  await t.lookup('7');
  t.live().querySelector('input.ask').value = '108.50';
  t.button('Encrypt & bid').click();
  await flush();
  assert.equal(t.chain.calls.placeBid, 0);
  assert.match(t.log().textContent, /EURC balance is 99\.99 EURC, short of the 100\.00 EURC/);

  const gate = deferred();
  t.chain.readMyBalances = async () => ({ usd: 0n, eur: 10_000n });
  t.chain.placeBid = async () => { t.chain.calls.placeBid++; await gate.promise; return { hash: HASH }; };
  const send = t.button('Encrypt & bid');
  send.click();
  send.click();
  await flush();
  t.chain.order = orderAt({ bids: 1, bidAt: [0, NOW, 0] });
  document.dispatch('visibilitychange');
  await flush();
  const pending = t.button('Pending');
  assert.ok(pending?.disabled, 'pending state survives a poll re-render');
  pending.click();
  gate.resolve();
  await flush();
  assert.equal(t.chain.calls.placeBid, 1);
  assert.match(t.log().textContent, /bid submitted and confirmed\. Submitted does not mean funded/);
});

test('Close: preflight uses the fresh order and does not send when it is no longer open', async () => {
  const t = await mount();
  t.chain.order = orderAt({ bids: 3, bidAt: [1, 1, 1] });
  await t.lookup('7');
  t.chain.order = orderAt({ stage: 'Closed', bids: 3, bidAt: [1, 1, 1], closedAt: NOW });
  t.button('Close bidding').click();
  await flush();
  assert.equal(t.chain.calls.closeOrder, 0);
  assert.match(t.log().textContent, /the order is Closed, not open\. Nothing was sent/);
});

// ------------------------------------------------------------------ private results binding

test('Private receipt: stale results never render after an edit, a new lookup or an account change', async () => {
  for (const change of ['edit', 'lookup', 'account']) {
    const gate = deferred();
    const t = await mount({ chain: { readMyReceipt: () => gate.promise } });
    await t.lookup('7');
    t.button('Check my escrow privately').click();
    await flush();
    assert.match(t.live().querySelector('.private-out').textContent, /private decryption signature/);
    if (change === 'edit') { t.orderInput().value = '8'; t.orderInput().dispatchEvent({ type: 'input' }); }
    if (change === 'lookup') await t.lookup('7');
    if (change === 'account') t.wallet.switchTo(D2);
    await flush();
    gate.resolve({ role: 'dealer1', funded: 10_000n, ask: 10_850n });
    await flush();
    assert.doesNotMatch(t.text(), /Funded|10[89]\.50/, `${change}: no stale private result`);
  }
});

test('Private check labels funded versus not funded for requester and dealer', async () => {
  const t = await mount({ address: M, chain: { readMyReceipt: async () => ({ role: 'merchant', maxPrice: 10_900n, budget: 0n }) } });
  t.chain.order = orderAt({ role: 'merchant' });
  await t.lookup('7');
  t.button('Check my escrow privately').click();
  await flush();
  const out = t.live().querySelector('.private-out');
  assert.match(out.textContent, /^Not funded/);
  assert.match(out.textContent, /short of your \$109\.00 USDC cap/);
  assert.ok(out.querySelector('.is-short'));

  const d = await mount({ chain: { readMyReceipt: async () => ({ role: 'dealer1', funded: 10_000n, ask: 10_850n }) } });
  d.chain.order = orderAt({ stage: 'Closed', closedAt: NOW, bids: 1, bidAt: [NOW - 5, 0, 0] });
  await d.lookup('7');
  d.button('Check my escrow privately').click();
  await flush();
  const dout = d.live().querySelector('.private-out');
  assert.match(dout.textContent, /^Funded/);
  assert.match(dout.textContent, /100\.00 EURC is escrowed/);
  assert.equal(JSON.stringify([...store.values()]).includes('108'), false);
});

// ------------------------------------------------------------------ order states, polling and timers

test('Expired shows Expired and refunded without a winner', async () => {
  const t = await mount();
  t.chain.order = orderAt({ stage: 'Expired', winner: 0, closedAt: NOW - 90_000, bids: 2 });
  await t.lookup('7');
  const view = t.live().querySelector('.order-view').textContent;
  assert.match(view, /Expired · refunded, not settled/);
  assert.match(view, /expired without settlement\. There is no winner, and every escrow was refunded/);
  assert.doesNotMatch(view, /Winning slot/);
});

test('Order shows requester and dealer addresses for identity', async () => {
  const t = await mount();
  await t.lookup('7');
  const hrefs = t.live().querySelector('.order-view').querySelectorAll('a').map((a) => a.getAttribute('href'));
  for (const a of [M, D1, D2, D3]) assert.ok(hrefs.includes(`https://testnet.bscscan.com/address/${a}`), a);
});

test('Focus or visibility re-reads the active order and keeps the typed ask and focus', async () => {
  const t = await mount();
  await t.lookup('7');
  const ask = t.live().querySelector('input.ask');
  ask.value = '108.5';
  ask.focus();
  t.chain.order = orderAt({ bids: 1, bidAt: [0, NOW, 0] });
  document.dispatch('visibilitychange');
  await flush();
  const fresh = t.live().querySelector('input.ask');
  assert.notEqual(fresh, ask, 'view re-rendered on change');
  assert.equal(fresh.value, '108.5');
  assert.equal(document.activeElement, fresh);
  assert.match(t.text(), /1 of 3/);
  // Past the deadline by chain time: bid closes, Close opens.
  t.chain.order = orderAt({ bids: 1, bidAt: [0, NOW, 0], chainTime: NOW + 601 });
  window.dispatch('focus');
  await flush();
  assert.equal(t.button('Encrypt & bid').disabled, true);
  assert.equal(t.button('Close bidding').disabled, false);
  // Hidden tabs do not re-read.
  const reads = t.chain.calls.readOrder;
  document.hidden = true;
  document.dispatch('visibilitychange');
  await flush();
  assert.equal(t.chain.calls.readOrder, reads);
});

test('A deadline timer re-evaluates the order at the boundary without duplicate timers', async () => {
  const t = await mount();
  const earlier = new Set(pendingTimers.keys());
  t.chain.order = orderAt({ bidDeadline: NOW + 1 });
  await t.lookup('7');
  await t.lookup('7');
  assert.equal(t.button('Close bidding').disabled, true);
  const armed = [...pendingTimers].filter(([k]) => !earlier.has(k));
  assert.deepEqual(armed.map(([, v]) => v.ms), [2000], 'one timer, armed for one second past the deadline');
  t.chain.order = orderAt({ bidDeadline: NOW + 1, chainTime: NOW + 2 });
  const before = t.chain.calls.readOrder;
  fireTimer(armed[0][0]);
  await flush();
  assert.equal(t.chain.calls.readOrder - before, 1, 'the deadline timer re-read the order once');
  assert.equal(t.button('Close bidding').disabled, false);
  assert.equal(t.button('Encrypt & bid').disabled, true);
});

test('Lookup cancellation: an edit during a read drops the stale result', async () => {
  const gate = deferred();
  const t = await mount();
  t.chain.order = () => gate.promise;
  await t.lookup('7');
  t.orderInput().value = '9';
  t.orderInput().dispatchEvent({ type: 'input' });
  gate.resolve(orderAt());
  await flush();
  assert.equal(t.live().querySelector('.order-view').textContent, '');
});

// ------------------------------------------------------------------ programmatic selection and view-bound writes

async function openRef(t, id = '42') {
  t.chain.openOrder = async () => { t.chain.calls.openOrder++; return { hash: HASH, orderId: id }; };
  fillOpen(t);
  t.button('Encrypt cap & open').click();
  await flush();
}
const viewButton = (t, id) => t.live().querySelector('.my-orders').querySelectorAll('li')
  .find((li) => li.textContent.includes(`Order ${id}`))?.querySelector('button');

test('View & check funding clears stale private details and drops a pending private read', async () => {
  const gate = deferred();
  const t = await mount({ address: M, chain: { readMyReceipt: () => gate.promise } });
  t.chain.order = orderAt({ role: 'merchant' });
  await t.lookup('7');
  t.button('Check my escrow privately').click();
  await flush();
  assert.match(t.live().querySelector('.private-out').textContent, /Order 7: .*private decryption signature/);
  await openRef(t, '42');
  assert.equal(t.orderInput().value, '7', 'auto-open does not replace the viewed order');
  viewButton(t, '42').click();
  assert.equal(t.orderInput().value, '42');
  assert.equal(t.live().querySelector('.private-out').textContent, '', 'pending hint cleared at once');
  assert.doesNotMatch(t.live().querySelector('.order-view').textContent, /Order ID7/, 'stale order cleared at once');
  await flush();
  gate.resolve({ role: 'merchant', maxPrice: 10_900n, budget: 10_900n });
  await flush();
  assert.match(t.text(), /Order ID42/);
  assert.equal(t.live().querySelector('.private-out').textContent, '', 'the order 7 result never renders');
});

test('View & check funding during an in-flight read loads the newly selected id', async () => {
  for (const busy of ['lookup', 'poll']) {
    const gate = deferred();
    const t = await mount({ address: M });
    await openRef(t, '42');
    t.chain.order = orderAt({ role: 'merchant' });
    await t.lookup('7');
    t.chain.order = (id) => (id === '7' ? gate.promise : orderAt({ role: 'merchant' }));
    if (busy === 'lookup') t.button('Look up').click();
    else document.dispatch('visibilitychange');
    await flush();
    viewButton(t, '42').click();
    gate.resolve(orderAt({ role: 'merchant' }));
    await flush();
    assert.equal(t.orderInput().value, '42', busy);
    assert.match(t.text(), /Order ID42/, `${busy}: new id shown`);
    assert.doesNotMatch(t.text(), /Order ID7/, `${busy}: old read dropped`);
  }
});

test('Repeating an explicit lookup of the same id clears the pending private hint and result', async () => {
  for (const how of ['lookup', 'view']) {
    const gate = deferred();
    const t = await mount({ address: M, chain: { readMyReceipt: () => gate.promise } });
    t.chain.order = orderAt({ role: 'merchant' });
    if (how === 'view') { await openRef(t, '7'); } else await t.lookup('7');
    assert.match(t.text(), /Order ID7/);
    t.button('Check my escrow privately').click();
    await flush();
    assert.match(t.live().querySelector('.private-out').textContent, /private decryption signature/);
    if (how === 'lookup') t.button('Look up').click();
    else viewButton(t, '7').click();
    assert.equal(t.live().querySelector('.private-out').textContent, '', `${how}: cleared at once`);
    await flush();
    gate.resolve({ role: 'merchant', maxPrice: 10_900n, budget: 10_900n });
    await flush();
    assert.equal(t.live().querySelector('.private-out').textContent, '', `${how}: stale result dropped`);
    assert.match(t.text(), /Order ID7/);
  }
});

test('Auto-open after opening never overwrites an id being typed', async () => {
  const t = await mount({ address: M });
  t.orderInput().value = '9';
  t.orderInput().dispatchEvent({ type: 'input' });
  await openRef(t, '42');
  assert.equal(t.orderInput().value, '9');
  assert.equal(t.live().querySelector('.order-view').textContent, '');
  assert.match(t.log().textContent, /Order 42 submitted and confirmed/);
  assert.match(t.live().querySelector('.my-orders').textContent, /Order 42opened/);
});

test('Open hint does not promise an unfunded cap is never sent', async () => {
  const t = await mount({ address: M });
  assert.doesNotMatch(t.text(), /never sent/);
  assert.match(t.text(), /can still change before the order is mined/);
});

test('Private verdicts on terminal orders use the past tense', async () => {
  const cases = [
    { stage: 'Filled', role: 'merchant', r: { role: 'merchant', maxPrice: 10_900n, budget: 10_900n, price: 10_850n }, want: /\$109\.00 USDC was escrowed for your \$109\.00 USDC cap/ },
    { stage: 'NoFill', role: 'merchant', r: { role: 'merchant', maxPrice: 10_900n, budget: 0n }, want: /was escrowed, short of your \$109\.00 USDC cap\. An unfunded cap counted as zero, so no quote could fill and every escrow was refunded/ },
    { stage: 'Expired', role: 'dealer1', r: { role: 'dealer1', funded: 10_000n, ask: 10_850n }, want: /100\.00 EURC was escrowed for your ask/ },
    { stage: 'NoFill', role: 'dealer1', r: { role: 'dealer1', funded: 5_000n }, want: /was escrowed, short of 100\.00 EURC by 50\.00 EURC\. An unfunded quote could not win; the escrow was refunded/ },
    { stage: 'Filled', role: 'dealer1', r: { role: 'dealer1' }, want: /No escrow was found for your slot on this order/ },
  ];
  for (const c of cases) {
    const t = await mount({ address: c.role === 'merchant' ? M : D1, chain: { readMyReceipt: async () => c.r } });
    t.chain.order = orderAt({ stage: c.stage, role: c.role, winner: c.stage === 'Filled' ? 1 : 0, closedAt: NOW - 100, bids: 3, bidAt: [1, 1, 1] });
    await t.lookup('7');
    t.button('Decrypt my private receipt').click();
    await flush();
    const out = t.live().querySelector('.private-out').textContent;
    assert.match(out, c.want, `${c.stage} ${c.role}`);
    assert.doesNotMatch(out, /\bis escrowed|is refunded|counts as zero|cannot win|Bid first/, `${c.stage} ${c.role}`);
  }
});

test('Writes are cancelled before sending when the order view changes during the preflight', async () => {
  const write = {
    bid: { order: orderAt(), label: 'Encrypt & bid', lead: 'Order 7 · Encrypted bid', sent: 'placeBid' },
    close: { order: orderAt({ bids: 3, bidAt: [1, 1, 1] }), label: 'Close bidding', lead: 'Order 7 · Close bidding', sent: 'closeOrder' },
  };
  const combos = [['bid', 'balance', 'edit'], ['bid', 'balance', 'lookup'], ['bid', 'rpc', 'edit'], ['close', 'rpc', 'edit'], ['close', 'rpc', 'view']];
  for (const [kind, stage, change] of combos) {
    const w = write[kind];
    const tag = `${kind}/${stage}/${change}`;
    // `parked` resolves when the write's preflight reaches the gated read; `gate` releases that read.
    const parked = deferred();
    const gate = deferred();
    const t = await mount({ address: change === 'view' ? M : D1 });
    t.chain.order = w.order;
    if (change === 'view') await openRef(t, '42');
    await t.lookup('7');
    if (kind === 'bid') t.live().querySelector('input.ask').value = '108.50';
    if (stage === 'balance') {
      t.chain.readMyBalances = () => { parked.resolve('balance'); return gate.promise; };
    } else {
      t.chain.order = (id) => { if (id === '7') parked.resolve('rpc'); return gate.promise; };
    }
    assert.ok(t.button(w.label), `${tag}: action shown`);
    t.button(w.label).click();
    assert.equal(await parked.promise, stage, `${tag}: preflight parked at the intended read`);
    if (change === 'edit') { t.orderInput().value = '8'; t.orderInput().dispatchEvent({ type: 'input' }); }
    if (change === 'lookup') { t.chain.order = w.order; await t.lookup('9'); }
    if (change === 'view') viewButton(t, '42').click();
    gate.resolve(stage === 'balance' ? { usd: 1_000_000n, eur: 1_000_000n } : w.order);
    const cancelled = new RegExp(`${w.lead}: cancelled because the order view changed\\. Nothing was sent`);
    await until(() => cancelled.test(t.log().textContent), `${tag}: cancellation logged`);

    assert.equal(t.chain.calls[w.sent], 0, `${tag}: nothing sent`);
  }
});

test('Order writes pass the view predicate down; a stale order never reaches the wallet, other orders do', async () => {
  const kinds = {
    bid: { order: orderAt(), label: 'Encrypt & bid', lead: 'Encrypted bid', fn: 'placeBid' },
    close: { order: orderAt({ bids: 3, bidAt: [1, 1, 1] }), label: 'Close bidding', lead: 'Close bidding', fn: 'closeOrder' },
    settle: { order: orderAt({ stage: 'Closed', bids: 3, bidAt: [1, 1, 1], closedAt: NOW }), label: 'Publish winner & settle', lead: 'Settle', fn: 'settleOrder' },
    expire: { order: orderAt({ stage: 'Closed', bids: 3, bidAt: [1, 1, 1], closedAt: NOW - 90_000 }), label: 'Expire & refund everyone', lead: 'Expire', fn: 'expireOrder' },
  };
  for (const [kind, k] of Object.entries(kinds)) {
    const gate = deferred();
    const prompts = [];
    const t = await mount();
    t.chain.order = k.order;
    // Mimics chain.js: the async step (encryption, decryptWinner, gas estimate) runs, then the wallet
    // prompt is only reached while the caller's view predicate still holds.
    t.chain[k.fn] = async (...args) => {
      const id = args[0];
      const opts = args.at(-1);
      assert.equal(typeof opts?.viewCurrent, 'function', `${kind}: viewCurrent passed down`);
      if (id === '7') await gate.promise;
      if (!opts.viewCurrent()) throw Object.assign(new Error('Cancelled because the order view changed. Nothing was sent.'), { code: 'STALE_VIEW' });
      prompts.push(id);
      return { hash: HASH, winner: 1 };
    };
    await t.lookup('7');
    if (kind === 'bid') t.live().querySelector('input.ask').value = '108.50';
    t.button(k.label).click();
    await flush();
    await t.lookup('8');
    assert.match(t.text(), /Order ID8/);
    if (kind === 'bid') t.live().querySelector('input.ask').value = '108.50';
    t.button(k.label).click();
    await until(() => prompts.includes('8'), `${kind}: order 8 reached the wallet`);
    gate.resolve();
    const cancelled = new RegExp(`Order 7 · ${k.lead}: cancelled because the order view changed\\. Nothing was sent`);
    await until(() => cancelled.test(t.log().textContent), `${kind}: order 7 cancelled`);
    assert.deepEqual(prompts, ['8'], `${kind}: no wallet prompt for order 7`);
    assert.doesNotMatch(t.log().textContent, /Order 7 · [^:]+: failed/, `${kind}: a cancel is not reported as a failure`);
    assert.match(t.log().textContent, new RegExp(`Order 8 · ${k.lead}: `), `${kind}: order 8 completed`);
  }
});

// ------------------------------------------------------------------ private details across refreshes

const privOut = (t) => t.live().querySelector('.private-out').textContent;

test('Escrow checked before bidding is cleared once the confirmed bid refreshes the same order', async () => {
  const t = await mount({ chain: { readMyReceipt: async () => ({ role: 'dealer1' }) } });
  await t.lookup('7');
  t.button('Check my escrow privately').click();
  await flush();
  assert.match(privOut(t), /No escrow found for your slot yet\. Bid first/);
  t.chain.placeBid = async () => { t.chain.calls.placeBid++; t.chain.order = orderAt({ bids: 1, bidAt: [NOW, 0, 0] }); return { hash: HASH }; };
  t.live().querySelector('input.ask').value = '108.50';
  t.button('Encrypt & bid').click();
  await until(() => /bid submitted and confirmed/.test(t.log().textContent), 'bid confirmed');
  await flush();
  assert.equal(t.chain.calls.placeBid, 1);
  assert.match(t.text(), /You already bid on this order/);
  assert.equal(privOut(t), '', 'the pre-bid escrow verdict is gone');
  assert.doesNotMatch(t.text(), /Bid first/);
  assert.equal(t.button('Check my escrow privately').disabled, false, 'a fresh check is available');
});

test('A refresh that moves stage, role or own bid drops private details and a pending private read', async () => {
  const changes = {
    stage: { order: orderAt({ stage: 'Closed', closedAt: NOW, bids: 1, bidAt: [0, NOW, 0] }), button: 'Check my escrow privately' },
    role: { order: orderAt({ role: 'dealer2' }), button: 'Check my escrow privately' },
    ownBid: { order: orderAt({ bids: 1, bidAt: [NOW, 0, 0] }), button: 'Check my escrow privately' },
  };
  for (const [name, c] of Object.entries(changes)) {
    // Shown result is cleared.
    const t = await mount({ chain: { readMyReceipt: async () => ({ role: 'dealer1', funded: 10_000n, ask: 10_850n }) } });
    await t.lookup('7');
    t.button('Check my escrow privately').click();
    await flush();
    assert.match(privOut(t), /^Funded/, `${name}: result shown`);
    t.chain.order = c.order;
    document.dispatch('visibilitychange');
    await flush();
    assert.equal(privOut(t), '', `${name}: shown result cleared`);

    // A pending read is invalidated, and its rebuilt button is released.
    const gate = deferred();
    const p = await mount({ chain: { readMyReceipt: () => { p.chain.calls.readMyReceipt++; return gate.promise; } } });
    await p.lookup('7');
    p.button('Check my escrow privately').click();
    await flush();
    p.chain.order = c.order;
    document.dispatch('visibilitychange');
    await flush();
    assert.equal(privOut(p), '', `${name}: pending hint cleared`);
    const rebuilt = p.button('Pending');
    assert.ok(rebuilt?.disabled, `${name}: rebuilt button shows the read is still pending`);
    rebuilt.click();
    assert.equal(p.chain.calls.readMyReceipt, 1, `${name}: duplicate guard holds`);
    gate.resolve({ role: 'dealer1', funded: 10_000n, ask: 10_850n });
    await flush();
    assert.equal(privOut(p), '', `${name}: stale private result never renders`);
    assert.equal(p.button('Pending'), undefined, `${name}: not stuck Pending`);
    assert.equal(p.button(c.button).disabled, false, `${name}: button usable again`);
  }
});

test('A refresh that changes only public details keeps private details', async () => {
  const t = await mount({ chain: { readMyReceipt: async () => ({ role: 'dealer1', funded: 10_000n, ask: 10_850n }) } });
  await t.lookup('7');
  t.button('Check my escrow privately').click();
  await flush();
  t.chain.order = orderAt({ bids: 1, bidAt: [0, 0, NOW] });
  document.dispatch('visibilitychange');
  await flush();
  assert.match(t.text(), /1 of 3/, 're-rendered');
  assert.match(privOut(t), /^Funded/, 'another dealer bidding does not touch this wallet\'s details');
});

test('A private read that finishes after a re-render never leaves the rebuilt button stuck Pending', async () => {
  for (const how of ['poll', 'same-id lookup']) {
    const gate = deferred();
    const t = await mount({ chain: { readMyReceipt: () => { t.chain.calls.readMyReceipt++; return gate.promise; } } });
    await t.lookup('7');
    t.button('Check my escrow privately').click();
    await flush();
    if (how === 'poll') {
      t.chain.order = orderAt({ bids: 1, bidAt: [0, 0, NOW] });
      document.dispatch('visibilitychange');
    } else {
      t.button('Look up').click();
    }
    await flush();
    const rebuilt = t.button('Pending');
    assert.ok(rebuilt?.disabled, `${how}: rebuilt as Pending`);
    rebuilt.click();
    assert.equal(t.chain.calls.readMyReceipt, 1, `${how}: duplicate guard holds`);
    gate.resolve({ role: 'dealer1', funded: 10_000n, ask: 10_850n });
    await flush();
    assert.equal(t.button('Pending'), undefined, `${how}: not stuck Pending`);
    const b = t.button('Check my escrow privately');
    assert.equal(b.disabled, false, `${how}: usable again`);
    if (how === 'poll') assert.match(privOut(t), /^Funded/, 'a public-only poll keeps the result');
    else assert.equal(privOut(t), '', 'an explicit same-id lookup drops the result');
    b.click();
    assert.equal(t.chain.calls.readMyReceipt, 2, `${how}: a new read can start`);
  }
});

test('A poll that clears private details does not cancel a pending write', async () => {
  for (const kind of ['bid', 'settle']) {
    const gate = deferred();
    const after = kind === 'bid'
      ? orderAt({ bids: 1, bidAt: [NOW, 0, 0] })
      : orderAt({ stage: 'Filled', winner: 1, closedAt: NOW, bids: 3, bidAt: [1, 1, 1] });
    const t = await mount({ chain: { readMyReceipt: async () => ({ role: 'dealer1', funded: 10_000n, ask: 10_850n }) } });
    t.chain.order = kind === 'bid' ? orderAt() : orderAt({ stage: 'Closed', closedAt: NOW, bids: 3, bidAt: [1, 1, 1] });
    const fn = kind === 'bid' ? 'placeBid' : 'settleOrder';
    let prompted = 0;
    t.chain[fn] = async (...args) => {
      const opts = args.at(-1);
      await gate.promise;
      if (!opts.viewCurrent()) throw Object.assign(new Error('stale'), { code: 'STALE_VIEW' });
      prompted++;
      return { hash: HASH, winner: 1 };
    };
    await t.lookup('7');
    t.button('Check my escrow privately').click();
    await flush();
    assert.match(privOut(t), /^Funded/);
    if (kind === 'bid') t.live().querySelector('input.ask').value = '108.50';
    t.button(kind === 'bid' ? 'Encrypt & bid' : 'Publish winner & settle').click();
    await flush();
    t.chain.order = after;
    document.dispatch('visibilitychange');
    await flush();
    assert.equal(privOut(t), '', `${kind}: private details cleared by the refresh`);
    gate.resolve();
    await until(() => /confirmed/.test(t.log().textContent), `${kind}: write completed`);
    assert.equal(prompted, 1, `${kind}: the write still reached the wallet`);
    assert.doesNotMatch(t.log().textContent, /cancelled/, `${kind}: not cancelled by the poll`);
  }
});

test('A poll re-render during a pending write does not cancel it', async () => {
  const gate = deferred();
  const t = await mount({ chain: { readMyBalances: () => gate.promise } });
  await t.lookup('7');
  t.live().querySelector('input.ask').value = '108.50';
  t.button('Encrypt & bid').click();
  await flush();
  t.chain.order = orderAt({ bids: 1, bidAt: [0, 0, NOW] });
  document.dispatch('visibilitychange');
  await flush();
  gate.resolve({ usd: 0n, eur: 10_000n });
  await flush();
  assert.equal(t.chain.calls.placeBid, 1);
  assert.match(t.log().textContent, /Order 7 · Encrypted bid: bid submitted and confirmed/);
});
