// Offline regression tests for the live desk and published examples in receipts.js.
// A tiny DOM double plus chain/wallet doubles; no network, wallet, browser or dependencies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { availableActions, initDesk } from '../js/desk.js';
import { initDashboard } from '../js/dashboard.js';
import { initReceipts } from '../js/receipts.js';
import { initSample } from '../js/demo.js';
import { getDeployment, getEvidence } from '../chain.js';
import evidence from '../evidence.json' with { type: 'json' };

// Dashboard totals come from public RPC; keep these tests offline.
globalThis.fetch = async () => { throw new Error('offline'); };

class FakeNode {
  parentNode = null;
  remove() {
    if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((n) => n !== this);
    this.parentNode = null;
  }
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
  prepend(node) { this.replaceChildren(node, ...this.childNodes); }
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
    const attr = /^\[([\w-]+)(?:="(\w+)")?\]$/.exec(compound);
    if (attr) {
      const value = this.getAttribute(attr[1]);
      return value != null && (attr[2] == null || value === attr[2]);
    }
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
    if (sel.includes(',')) return sel.split(',').flatMap((s) => this.querySelectorAll(s));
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

const v = {
  supplier: getDeployment().deployer, customer: getDeployment().testCustomer,
  lenders: getDeployment().testLenders[0], stage: 'Quoting', quotedAt: [0, 0, 0],
  chainTime: 10, quoteDeadline: 20, role: 'lender', slot: 1, winner: 0, quotes: 0,
};

test('role, deadline and previous quotes determine whether a fee can be submitted', () => {
  assert.deepEqual(availableActions(v), ['quote']);
  assert.deepEqual(availableActions({ ...v, quotedAt: [1, 0, 0] }), []);
  assert.deepEqual(availableActions({ ...v, slot: 0, role: 'observer' }), []);
  assert.deepEqual(availableActions({ ...v, chainTime: 20 }), ['closeQuotes']);
  assert.deepEqual(availableActions({ ...v, testLenders: true }), ['quoteWithTestLenders']);
});

test('confirmation, waiver, repayment, audit and expiry are scoped to stage and role', () => {
  const stage = (stage, props) => availableActions({ ...v, stage, ...props });
  assert.deepEqual(stage('Submitted'), []);
  assert.deepEqual(stage('Submitted', { role: 'customer' }), ['confirm']);
  assert.deepEqual(stage('Submitted', { role: 'supplier', testCustomer: true }), ['confirm']);
  assert.deepEqual(stage('Funded', { winner: 1 }), ['releasePledge']);
  assert.deepEqual(stage('Funded', { winner: 2 }), []);
  assert.deepEqual(stage('Funded', { winner: 2, role: 'customer', slot: 0 }), ['repay']);
  assert.deepEqual(stage('Repaid', { winner: 2, role: 'supplier' }), ['audit']);
  assert.deepEqual(stage('Closed', { pendingSince: 10, chainTime: 86410 }), ['settleInvoice', 'expireInvoice']);
});

function setup(adapter) {
  globalThis.Node = FakeNode;
  const root = new FakeEl('main');
  globalThis.document = { root, createElement: (tag) => new FakeEl(tag) };
  const wallet = { state: { address: v.supplier }, subscribe(fn) { this.changed = fn; } };
  const desk = initDesk(root, wallet, async () => ({
    readInvoice: async () => ({ ...v, stage: 'Checking' }), errorMessage: (e) => e.message, ...adapter,
  }));
  return { root, desk, wallet };
}

test('the hero invoice link follows the current preview and omits unusable targets', async (t) => {
  const { root } = setup();
  document.querySelector = (selector) => root.querySelector(selector);
  document.querySelectorAll = (selector) => root.querySelectorAll(selector);
  document.createElement = (tag) => Object.assign(new FakeEl(tag), { classList: { toggle() {} } });
  const originalMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: true });
  t.after(() => {
    if (originalMatchMedia) globalThis.matchMedia = originalMatchMedia;
    else delete globalThis.matchMedia;
  });
  const sample = new FakeEl('figure');
  sample.setAttribute('id', 'sample');
  const invoice = new FakeEl('article');
  invoice.className = 'invoice';
  const link = new FakeEl('a');
  link.setAttribute('id', 'sample-invoice-link');
  link.hidden = true;
  const next = new FakeEl('button');
  next.setAttribute('data-turn', '1');
  next.dataset.turn = '1';
  sample.append(invoice, link, next);
  for (const id of ['cash-label', 'number', 'business', 'cash', 'invoice-fields', 'sample-index', 'sample-outcome', 'attempt', 'hash-bars']) {
    const el = document.createElement('span');
    el.setAttribute('id', id);
    sample.append(el);
  }
  root.append(sample);
  initSample([]);
  assert.equal(sample.hidden, true);
  assert.equal(link.getAttribute('href'), null);
  sample.hidden = false;

  const [honest, inflated, repledged] = await getEvidence();
  initSample([honest, inflated, { ...repledged, invoiceId: 'invalid' }]);
  assert.equal(link.hidden, false);
  assert.equal(link.getAttribute('href'), `#/live/${honest.invoiceId}`);
  next.click();
  assert.equal(link.getAttribute('href'), `#/live/${inflated.invoiceId}`);
  next.click();
  assert.equal(link.hidden, true);
  assert.equal(link.getAttribute('href'), null);
});

const records = evidence.records;
const byFlow = Object.fromEntries(records.map((r) => [r.flow, r]));
const stepCount = (r) => Object.keys(r.txs).length;
const fmtAmount = (wei) => { const a = BigInt(wei); return `${(a / 1000000n).toLocaleString('en-US')}.${String(a % 1000000n).padStart(6, '0')}`; };

const tick = () => new Promise((resolve) => setImmediate(resolve));
const find = (root, text) => root.querySelectorAll('button').find((b) => b.textContent === text);

test('the public desk shows a pending lookup until the requested record arrives', async () => {
  let resolve;
  const { root, desk, wallet } = setup({ readInvoice: () => new Promise((done) => { resolve = done; }) });
  wallet.state.address = null;
  await desk.showLive();
  assert.match(root.textContent, new RegExp(`#${byFlow.inflated.invoiceId} · Tenfold claim`));
  const load = desk.showLive(String(byFlow.honest.invoiceId));
  await tick();
  assert.match(root.textContent, /Reading the public record/);
  resolve({ ...v, role: 'observer', stage: 'Repaid' });
  await load;
  assert.doesNotMatch(root.textContent, /Reading the public record/);
  assert.match(root.textContent, new RegExp(`Invoice #${byFlow.honest.invoiceId} · Repaid`));
  assert.equal(find(root, 'Decrypt my fields'), undefined);
});

test('a missing chain bundle offers a manual reload instead of retrying an obsolete URL', async t => {
  const { root, wallet } = setup();
  const location = globalThis.location;
  let reloads = 0;
  globalThis.location = { reload() { reloads++; } };
  t.after(() => { globalThis.location = location; });
  const desk = initDesk(root, wallet, async () => {
    throw new TypeError('Failed to fetch dynamically imported module: https://example.org/chain-old.js');
  });
  await desk.showLive('8');
  assert.doesNotMatch(root.textContent, /chain-old|Retry/);
  assert.equal(reloads, 0);
  find(root, 'Reload page').click();
  assert.equal(reloads, 1);
});

test('receipts link every step and recover from an unavailable verifier', async (t) => {
  const { root, wallet } = setup();
  document.querySelector = (selector) => root.querySelector(selector);
  for (const id of ['live-root', 'deploy-root', 'evidence-root', 'adapter-status', 'evidence-retry']) {
    const node = new FakeEl(id === 'evidence-retry' ? 'button' : 'div');
    node.setAttribute('id', id);
    root.append(node);
  }
  document.querySelector('#adapter-status').append(new FakeEl('span'));
  const location = globalThis.location;
  globalThis.location = { hash: '#/receipts' };
  t.after(() => { globalThis.location = location; });
  let available = false;
  const receipts = initReceipts(wallet, async () => ({ verifyEvidence: async () => {
    if (!available) throw new Error('Unavailable');
    return { ok: true, checks: [{ label: 'Receipt', ok: true }] };
  } }));
  receipts.show();
  const links = () => root.querySelectorAll('#evidence-root a').map((a) => a.getAttribute('href'))
    .filter((url) => url.startsWith('https://testnet.bscscan.com/tx/'));
  assert.equal(new Set(links()).size, records.reduce((n, r) => n + stepCount(r), 0));
  assert.match(root.textContent, new RegExp(fmtAmount(byFlow.honest.demo.fee).replace('.', '\\.')));
  const verify = find(root, 'Verify all');
  const pending = verify.onclick();
  assert.equal(verify.disabled, true);
  await pending;
  assert.equal(verify.disabled, false);
  assert.match(root.textContent, /0 of 3 verified/);
  available = true;
  receipts.setRecords(await getEvidence());
  assert.equal(links().length, records.reduce((n, r) => n + stepCount(r), 0) * 2);
  await verify.onclick();
  assert.match(root.textContent, /6 of 6 verified/);
  receipts.show();
  assert.match(root.textContent, /6 of 6 verified/);
});

test('the dashboard clears a decrypted balance after claiming or returning from the desk and rereads authorization', async () => {
  const { root, wallet } = setup();
  document.querySelector = (selector) => root.querySelector(selector);
  const append = (id, tag = 'div', parent = root) => {
    const node = new FakeEl(tag);
    node.setAttribute('id', id);
    parent.append(node);
    return node;
  };
  const dash = append('dashboard-root');
  for (const id of ['metric-records', 'metric-funded', 'metric-refused', 'metric-open', 'dash-wallet', 'dash-gas', 'dash-balance',
    'dash-balance-note', 'role-section', 'role-panel', 'role-kicker', 'role-title', 'role-summary', 'role-metrics', 'role-tasks',
    'next-title', 'next-detail', 'role-boundary', 'ledger-rows', 'dash-ledger-title', 'claim-status']) append(id, 'div', dash);
  for (const id of ['tab-supplier', 'connect-dashboard', 'claim-test', 'authorize-test', 'decrypt-balance']) append(id, 'button', dash);
  for (const step of ['claim', 'authorize', 'desk']) {
    const item = append('step-' + step, 'li', dash);
    item.setAttribute('data-claim-step', step);
    append('pill-' + step, 'span', item).className = 'dash-step-state';
  }
  let authorized = true;
  let balance = 1_000_000n;
  const dashboard = initDashboard(wallet, async () => ({
    readGasBalance: async () => 10n,
    hasConfidentialBalance: async () => true,
    isAuthorized: async () => authorized,
    readMyBalance: async () => balance,
    claimUsdc: async () => {
      balance += 1_000_000_000_000n;
      return { hash: '0x' + '1'.repeat(64) };
    },
  }));
  const get = (id) => dash.querySelector('#' + id);
  await tick();
  assert.equal(get('authorize-test').disabled, true);

  get('decrypt-balance').click();
  await tick();
  assert.equal(get('dash-balance').textContent, '1.00 cUSDCMock');
  get('claim-test').click();
  await tick();
  assert.equal(get('dash-balance').textContent, 'Encrypted');
  assert.match(get('claim-status').textContent, /Confirmed/);

  get('decrypt-balance').click();
  await tick();
  assert.equal(get('dash-balance').textContent, '1,000,001.00 cUSDCMock');
  authorized = false;
  await dashboard.show();
  assert.equal(get('dash-balance').textContent, 'Encrypted');
  assert.equal(get('authorize-test').disabled, false);
});

test('dashboard rows and live desk invoice view verify recorded invoices inline', async () => {
  let verifiedIds = [];
  const adapter = {
    readGasBalance: async () => 10n,
    hasConfidentialBalance: async () => true,
    isAuthorized: async () => true,
    readInvoice: async () => ({ ...v, role: 'observer', stage: 'Repaid' }),
    verifyEvidence: async (record) => {
      verifiedIds.push(String(record.invoiceId));
      return { ok: true, checks: [{ label: 'Zama KMS signatures prove the winning slot', ok: true }] };
    },
  };
  const { root, desk, wallet } = setup(adapter);
  document.querySelector = (selector) => root.querySelector(selector);
  const append = (id, tag = 'div', parent = root) => {
    const node = new FakeEl(tag);
    node.setAttribute('id', id);
    parent.append(node);
    return node;
  };
  const dash = append('dashboard-root');
  for (const id of ['metric-records', 'metric-funded', 'metric-refused', 'metric-open', 'dash-wallet', 'dash-gas', 'dash-balance',
    'dash-balance-note', 'role-section', 'role-panel', 'role-kicker', 'role-title', 'role-summary', 'role-metrics', 'role-tasks',
    'next-title', 'next-detail', 'role-boundary', 'ledger-rows', 'dash-ledger-title', 'claim-status']) append(id, 'div', dash);
  for (const id of ['tab-supplier', 'connect-dashboard', 'claim-test', 'authorize-test', 'decrypt-balance']) append(id, 'button', dash);
  for (const step of ['claim', 'authorize', 'desk']) {
    const item = append('step-' + step, 'li', dash);
    item.setAttribute('data-claim-step', step);
    append('pill-' + step, 'span', item).className = 'dash-step-state';
  }
  initDashboard(wallet, async () => adapter);
  await tick();
  const dashButtons = dash.querySelectorAll('#ledger-rows button').filter((b) => b.textContent === 'Verify on BSC');
  assert.equal(dashButtons.length, 3);
  await dashButtons[0].onclick();
  assert.deepEqual(verifiedIds, [String(byFlow.honest.invoiceId)]);
  assert.match(dash.querySelector('#ledger-rows').textContent, /Verified/);

  await desk.showLive(String(byFlow.honest.invoiceId));
  const liveVerify = find(root, 'Verify on BSC');
  assert.ok(liveVerify);
  await liveVerify.onclick();
  assert.deepEqual(verifiedIds, [String(byFlow.honest.invoiceId), String(byFlow.honest.invoiceId)]);
  assert.match(root.textContent, /All 1 checks passed/);
});

test('the lender form warns that an underfunded quote cannot win or be replaced', async () => {
  const { root, desk } = setup({ readInvoice: async () => v });
  await desk.showLive('8');
  assert.ok(find(root, 'Encrypt fee & prefund'));
  assert.match(root.textContent, /You can quote only once/);
  assert.match(root.textContent, /Without enough cUSDCMock to cover the full amount, your quote cannot win/);
});

test('rejecting a signature restores buttons; changing wallet clears private fields', async () => {
  const { root, desk, wallet } = setup({
    publishDecision: async () => { throw new Error('Rejected'); },
    readMyView: async () => ({ fee: 1234567n }),
  });
  await desk.showLive('8');
  const send = find(root, 'Publish signed decision');
  send.click();
  assert.equal(send.disabled, true);
  await tick();
  assert.match(root.textContent, /Rejected/);
  assert.equal(send.disabled, false);
  find(root, 'Decrypt my fields').click();
  await tick();
  assert.match(root.textContent, /1\.234567/);
  wallet.state.address = null;
  wallet.changed();
  assert.doesNotMatch(root.textContent, /1\.234567/);
});

test('a stale rejection cannot disable controls or replace feedback on the next invoice', async () => {
  let reject;
  const { root, desk } = setup({ publishDecision: () => new Promise((_, no) => { reject = no; }) });
  await desk.showLive('8');
  find(root, 'Publish signed decision').click();
  await desk.showLive('9');
  reject(new Error('old wallet'));
  await tick();
  assert.match(root.textContent, /Invoice #9/);
  assert.doesNotMatch(root.textContent, /old wallet/);
  assert.equal(find(root, 'Refresh').disabled, false);
});

test('renewing wallet access preserves the desk and leaves retry to the user', async () => {
  let attempts = 0;
  let renewals = 0;
  const { root, desk } = setup({
    publishDecision: async () => { attempts++; throw new Error('could not coalesce error'); },
    canRenewAccess: () => true,
    renewAccess: async current => { assert.ok(current()); renewals++; },
  });
  await desk.showLive('8');
  const submit = find(root, 'Publish signed decision');
  submit.click();
  await tick();
  assert.doesNotMatch(root.textContent, /coalesce/);
  find(root, 'Renew wallet access').click();
  await tick();
  assert.match(root.textContent, /Access renewed/);
  assert.equal(renewals, 1);
  assert.equal(attempts, 1);
  assert.equal(find(root, 'Publish signed decision'), submit);
});

test('one-wallet copy is scoped to this invoice, tab and account, and never to independent customers', async (t) => {
  t.mock.method(globalThis, 'FormData', function () {
    return Object.entries({
      customer: v.customer,
      lender1: v.lenders[0],
      lender2: v.lenders[1],
      lender3: v.lenders[2],
      amount: '25000',
      maxFee: '650',
      number: 'INV-830',
      supplierName: 'Test supplier',
    });
  });
  const location = globalThis.location;
  globalThis.location = { hash: '#/live' };
  t.after(() => { globalThis.location = location; });
  let independent = false;
  const { root, desk, wallet } = setup({
    UNIT: 1_000_000n,
    testParties: () => ({ customer: v.customer, panels: [v.lenders] }),
    submitInvoice: async () => ({ invoiceId: '7', hash: '0x' + 'ab'.repeat(32) }),
    readInvoice: async () => ({ ...v, stage: 'Submitted', testCustomer: !independent, role: independent ? 'customer' : 'supplier' }),
  });
  const reference = () => root.querySelectorAll('input').find((i) => i.getAttribute('name') === 'number').getAttribute('value');
  const submit = async () => {
    await desk.showLive();
    const form = root.querySelector('.desk-panel form');
    form.dispatchEvent({ type: 'submit', currentTarget: form });
    await tick();
    assert.equal(globalThis.location.hash, '#/live/7');
    await desk.showLive('7');
  };
  await submit();
  assert.equal(reference(), 'INV-830');
  wallet.changed();
  await tick();
  assert.equal(reference(), '');
  await submit();
  await desk.showLive('8');
  assert.equal(reference(), '');
  assert.doesNotMatch(root.textContent, /Confirmed ·/);
  await submit();
  desk.hideLive();
  await desk.showLive('7');
  assert.equal(reference(), '');
  independent = true;
  await submit();
  assert.equal(reference(), '');
});

test('live desk renders Supplier, Customer, Lender and Auditor role views with direct wallet inputs and one-click test fill', async () => {
  const altLenders = [
    '0x00000000000000000000000000000000000000a1',
    '0x00000000000000000000000000000000000000a2',
    '0x00000000000000000000000000000000000000a3',
  ];
  const { root, desk } = setup({
    testParties: () => ({ customer: v.customer, panels: [v.lenders, altLenders] }),
  });
  await desk.showLive(null, { role: 'supplier' });
  const tabs = root.querySelectorAll('.desk-role-tab').map((t) => t.textContent);
  assert.deepEqual(tabs, ['Supplier', 'Customer', 'Lender', 'Auditor']);
  assert.match(root.textContent, /Fund an invoice · Supplier/);
  assert.match(root.textContent, /Customer wallet/);
  assert.match(root.textContent, /Invite lender 1/);
  assert.match(root.textContent, /Use test counterparties/);
  assert.doesNotMatch(root.textContent, /Test panel|Counterparty set|Single-wallet sandbox/i);
  const fillBtn = find(root, 'Use test counterparties');
  fillBtn.click();
  const fieldVal = (name) => root.querySelectorAll('input').find((i) => i.getAttribute('name') === name).value;
  assert.equal(fieldVal('customer'), v.customer);
  assert.equal(fieldVal('lender1'), v.lenders[0]);
  fillBtn.click();
  assert.equal(fieldVal('lender1'), altLenders[0]);
  await desk.showLive(null, { role: 'customer' });
  assert.match(root.textContent, /Customer desk/);
  await desk.showLive(null, { role: 'lender' });
  assert.match(root.textContent, /Lender desk/);
  await desk.showLive(null, { role: 'auditor' });
  assert.match(root.textContent, /Auditor desk/);
});
