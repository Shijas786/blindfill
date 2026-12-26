// Offline regression tests for the live desk and dashboard.
// A tiny DOM double plus chain/wallet doubles; no network, wallet, browser or dependencies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { availableActions, handoff, initDesk } from '../js/desk.js';
import { initDashboard } from '../js/dashboard.js';
import { getDeployment } from '../chain.js';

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
  assert.deepEqual(availableActions({ ...v, testLenders: true, quotes: 1, quotedAt: [1, 0, 0] }), ['quoteWithTestLenders']);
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


const tick = () => new Promise((resolve) => setImmediate(resolve));
const find = (root, text) => root.querySelectorAll('button').find((b) => b.textContent === text);

test('the public desk shows a pending lookup until the requested record arrives', async () => {
  let resolve;
  const { root, desk, wallet } = setup({ readInvoice: () => new Promise((done) => { resolve = done; }) });
  wallet.state.address = null;
  await desk.showLive();
  assert.match(root.textContent, /Onchain invoice ID/);
  const load = desk.showLive('42');
  await tick();
  assert.match(root.textContent, /Reading the public record/);
  resolve({ ...v, role: 'observer', stage: 'Repaid' });
  await load;
  assert.doesNotMatch(root.textContent, /Reading the public record/);
  assert.match(root.textContent, /Invoice #42 · Repaid/);
  assert.ok(root.querySelectorAll('a').some((a) => a.getAttribute('href') === `https://testnet.bscscan.com/address/${getDeployment().blindFill}#events`));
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

test('the dashboard shows newest invoices and updates role labels when wallets change', async () => {
  const adapter = {
    readGasBalance: async () => 10n,
    hasConfidentialBalance: async () => true,
    isAuthorized: async () => true,
  };
  const { root, wallet } = setup(adapter);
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
  let invoices = [{ ...v, invoiceId: '42' }, { ...v, invoiceId: '105', stage: 'Repaid', winner: 2 }];
  const dashboard = initDashboard(wallet, async () => adapter, async () => {
    if (!invoices) throw new Error('offline');
    return { invoices, total: invoices.length, funded: 1, open: 1, refused: 0 };
  });
  await dashboard.show();
  const ledger = dash.querySelector('#ledger-rows');
  assert.deepEqual(ledger.querySelectorAll('tr').map((r) => r.firstChild.textContent), ['#105', '#42']);
  assert.equal(ledger.querySelector('a').getAttribute('href'), '#/live/105');
  assert.match(ledger.textContent, /Repaid · Lender 2Supplier/);
  wallet.state.address = v.lenders[1];
  wallet.changed(wallet.state);
  await tick();
  assert.equal(ledger.querySelector('tr').children[2].textContent, 'Lender 2');
  invoices = [];
  await dashboard.show();
  assert.match(ledger.textContent, /No invoices/);
  invoices = null;
  await dashboard.show();
  assert.match(ledger.textContent, /Could not load recent invoices/);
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

test('repayment distinguishes the mined transaction from the signed result', async () => {
  const hash = '0x' + 'ab'.repeat(32);
  let stage = 'Funded';
  const { root, desk } = setup({
    readInvoice: async () => ({ ...v, stage, role: 'customer', slot: 0, winner: 1 }),
    repayInvoice: async (id, options) => {
      assert.equal(id, '42');
      assert.equal(options.legacyCustomer, undefined);
      stage = 'Repaying';
      return { hash };
    },
    finishRepayment: async () => {
      stage = 'Repaid';
      return { hash };
    },
  });
  await desk.showLive('42');
  find(root, 'Send repayment').click();
  await tick();
  assert.match(root.textContent, /Transaction mined/);
  assert.match(root.textContent, /pledge is still active/);
  assert.ok(root.querySelectorAll('a').some((a) => a.getAttribute('href') === `https://testnet.bscscan.com/tx/${hash}`));
  find(root, 'Publish signed repayment result').click();
  await tick();
  assert.match(root.textContent, /confirmed payment and released the pledge/);
  assert.equal(find(root, 'Publish signed repayment result'), undefined);
});

test('existing invoices keep their legacy customer and lender actions', async () => {
  let stage = 'Submitted';
  const { root, desk } = setup({
    readInvoice: async () => ({ ...v, stage, role: 'supplier', testCustomer: true, testLenders: true, quotes: 1, quotedAt: [1, 0, 0] }),
  });
  await desk.showLive('42');
  assert.match(root.textContent, /Enter its customer copy using the supplier wallet/);
  stage = 'Quoting';
  await desk.showLive('42');
  assert.ok(find(root, 'Request next legacy lender quote'));
  stage = 'Funded';
  await desk.showLive('42');
  assert.ok(find(root, 'Send repayment from legacy customer'));
});

test('submission opens the new onchain ID and shows the mined transaction there only', async (t) => {
  const hash = '0x' + 'ab'.repeat(32);
  const previous = globalThis.location;
  globalThis.location = { hash: '#/live' };
  t.after(() => { globalThis.location = previous; });
  t.mock.method(globalThis, 'FormData', function () {
    return Object.entries({
      customer: v.customer, lender1: v.lenders[0], lender2: v.lenders[1], lender3: v.lenders[2],
      amount: '25000', maxFee: '650', number: 'INV-830', supplierName: 'Test supplier',
    });
  });
  const { root, desk } = setup({
    submitInvoice: async (invoice) => {
      assert.equal(invoice.customer, v.customer);
      assert.deepEqual(invoice.lenders, v.lenders);
      assert.equal(invoice.amount, 25_000_000_000n);
      assert.equal(invoice.maxFee, 650_000_000n);
      return { hash, invoiceId: '42' };
    },
    readInvoice: async (id) => id === '42' ? { ...v, stage: 'Submitted' } : null,
  });
  await desk.showLive();
  const form = root.querySelector('.desk-panel form');
  form.dispatchEvent({ type: 'submit', currentTarget: form });
  await tick();
  assert.equal(location.hash, '#/live/42');
  await desk.showLive('42');
  assert.ok(root.querySelectorAll('a').some((a) => a.getAttribute('href') === `https://testnet.bscscan.com/tx/${hash}`));
  await desk.showLive('43');
  assert.match(root.textContent, /Invoice not found/);
  assert.doesNotMatch(root.textContent, /Transaction mined/);
});

test('live desk renders all four roles with empty wallet fields for a new invoice', async () => {
  const { root, desk } = setup();
  await desk.showLive(null, { role: 'supplier' });
  const tabs = root.querySelectorAll('.desk-role-tab').map((t) => t.textContent);
  assert.deepEqual(tabs, ['Supplier', 'Customer', 'Lender', 'Auditor']);
  assert.match(root.textContent, /Fund an invoice · Supplier/);
  assert.match(root.textContent, /Customer wallet/);
  assert.match(root.textContent, /Invite lender 1/);
  assert.doesNotMatch(root.textContent, /Use test counterparties|Test panel|Counterparty set|Single-wallet sandbox/i);
  const fieldVal = (name) => root.querySelectorAll('input').find((i) => i.getAttribute('name') === name).value;
  assert.equal(fieldVal('customer'), '');
  assert.equal(fieldVal('lender1'), '');
  await desk.showLive(null, { role: 'customer' });
  assert.match(root.textContent, /Customer desk/);
  await desk.showLive(null, { role: 'lender' });
  assert.match(root.textContent, /Lender desk/);
  await desk.showLive(null, { role: 'auditor' });
  assert.match(root.textContent, /Auditor desk/);
});

test('each stage names whose turn it is', () => {
  const turn = (stage, props) => handoff({ ...v, stage, ...props }).turn;
  assert.equal(turn('Submitted'), 'Customer');
  assert.match(turn('Submitted', { testCustomer: true }), /Supplier/);
  assert.equal(turn('Quoting'), 'Invited lenders');
  assert.equal(turn('Quoting', { chainTime: 20 }), 'Anyone');
  assert.equal(turn('Funded'), 'Customer');
  assert.match(turn('Repaying'), /proof pending/);
  for (const stage of ['Repaid', 'Refused', 'NoQuote', 'Expired', 'Released']) assert.match(turn(stage), /^No one/);
});

test('a visitor without a wallet verifies an invoice and sees evidence, gaps and what stays private', async () => {
  const hash = '0x' + 'cd'.repeat(32);
  const { root, desk, wallet } = setup({
    readInvoice: async () => ({ ...v, stage: 'Repaid', role: 'observer', winner: 1 }),
    verifyInvoice: async (id) => ({
      invoiceId: id, block: 123, ok: false,
      steps: [
        { title: 'Funding', status: 'verified', detail: 'Lender 1 won.', txs: [{ label: 'Settlement', hash }] },
        { title: 'Repayment', status: 'unverified', detail: 'No record', txs: [] },
      ],
    }),
  });
  wallet.state.address = null;
  await desk.showLive('31');
  assert.doesNotMatch(root.textContent, /Supplier desk · Connect/);
  find(root, 'Verify this invoice').click();
  await tick();
  assert.match(root.textContent, /Funding · Verified/);
  assert.match(root.textContent, /Repayment · Unverified/);
  assert.match(root.textContent, /1 step\(s\) unverified/);
  assert.match(root.textContent, /No recordStays private/);
  assert.match(root.textContent, /Stays private/);
  assert.ok(root.querySelectorAll('a').some((a) => a.getAttribute('href') === `https://testnet.bscscan.com/tx/${hash}`));
});

test('the supplier copies the invoice link for whoever moves next', async (t) => {
  let copied;
  const previous = { location: globalThis.location, navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator') };
  globalThis.location = { href: 'https://example.org/app/#/live/42' };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (text) => { copied = text; } } } });
  t.after(() => {
    globalThis.location = previous.location;
    Object.defineProperty(globalThis, 'navigator', previous.navigator);
  });
  let stage = 'Submitted';
  const { root, desk } = setup({ readInvoice: async () => ({ ...v, stage, role: 'supplier', winner: 1 }) });
  for (const [next, label] of [['Submitted', 'customer'], ['Quoting', 'lenders'], ['Funded', 'customer']]) {
    stage = next;
    copied = null;
    await desk.showLive('42');
    find(root, `Copy link for ${label}`).click();
    await tick();
    assert.equal(copied, 'https://example.org/app/#/live/42');
    assert.match(root.textContent, /Link copied/);
  }
});

test('a sent payment is not offered again while the network still shows the invoice as funded', async () => {
  const { root, desk } = setup({
    readInvoice: async () => ({ ...v, stage: 'Funded', role: 'customer', slot: 0, winner: 1 }),
    repayInvoice: async () => ({ hash: '0x' + 'ab'.repeat(32) }),
  });
  await desk.showLive('42');
  find(root, 'Send repayment').click();
  await tick();
  assert.match(root.textContent, /Do not pay again/);
  assert.equal(find(root, 'Send repayment'), undefined);
});
