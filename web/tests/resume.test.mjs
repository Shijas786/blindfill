import test from 'node:test';
import assert from 'node:assert/strict';
import { Interface, ZeroHash } from 'ethers';
import { BLINDFILL_ABI } from '../chain.js';
import {
  BID_MARGIN,
  SCENARIO_GAS as G,
  Sender,
  applyQuote,
  checkScenarioState,
  ensureOperator,
  legacySponsorSpend,
  missedBidError,
  missedBids,
  quoteScenario,
  remainingNeeds,
  scenarioSteps,
  sponsorLabel,
  sponsored,
} from '../../scripts/lib.mjs';

const h = (n) => '0x' + n.toString(16).padStart(64, '0');
const contract = '0x' + '11'.repeat(20);
const addr = '0x' + 'ab'.repeat(20);
const txOf = (labels) => Object.fromEntries(labels.map((l, i) => [l, h(i + 1)]));
const labels = (absent, tx = {}, approved = {}) => scenarioSteps(absent, tx, approved).map((s) => s.label);
const fresh = { merchant: false, dealer1: false, dealer2: false, dealer3: false };

test('fresh fill plan needs every step per role', () => {
  const n = remainingNeeds([], {}, fresh, 1n);
  assert.equal(n.merchant, G.faucet + G.operator + G.open + G.close + G.settle + G.revoke);
  for (const d of ['dealer1', 'dealer2', 'dealer3']) assert.equal(n[d], G.faucet + G.operator + G.bid + G.revoke);
});

test('resume after open, faucets, operators and bids quotes only what is left', () => {
  const done = ['merchant:faucet', 'merchant:operator', 'dealer1:faucet', 'dealer1:operator', 'dealer2:faucet',
    'dealer2:operator', 'dealer3:faucet', 'dealer3:operator', 'open', 'bid:1', 'bid:2', 'bid:3'];
  const tx = txOf(done);
  const n = remainingNeeds([], tx, fresh, 2n);
  assert.deepEqual(n, { merchant: (G.close + G.settle + G.revoke) * 2n, dealer1: G.revoke * 2n, dealer2: G.revoke * 2n, dealer3: G.revoke * 2n });
  // Operator steps stay out once open/bid exist, even with approval revoked.
  const revoked = { ...tx, 'merchant:revoke': h(99), 'dealer1:revoke': h(98) };
  assert.ok(!labels([], revoked, fresh).some((l) => l.endsWith(':operator')));
});

test('operator is skipped when open was sent without a recorded operator step', () => {
  const tx = txOf(['merchant:faucet', 'open']);
  assert.ok(!labels([], tx, fresh).includes('merchant:operator'));
  assert.equal(remainingNeeds([], tx, fresh, 1n).merchant, G.close + G.settle + G.revoke);
});

test('existing approval skips an unsent operator step; a sent one is still awaited', () => {
  assert.ok(!labels([], {}, { ...fresh, dealer2: true }).includes('dealer2:operator'));
  const tx = txOf(['dealer2:operator']);
  assert.ok(labels([], tx, { ...fresh, dealer2: true }).includes('dealer2:operator'));
  assert.equal(remainingNeeds([], tx, { ...fresh, dealer2: true }, 1n).dealer2, G.faucet + G.bid + G.revoke);
  // Sent but not holding now (expired or still pending): a renewal is budgeted.
  assert.equal(remainingNeeds([], tx, fresh, 1n).dealer2, G.operator + G.faucet + G.bid + G.revoke);
});

test('fully completed plans need nothing', () => {
  for (const absent of [[], [3]]) {
    const tx = txOf(labels(absent, {}, fresh));
    assert.deepEqual(remainingNeeds(absent, tx, fresh, 1n), {});
    assert.doesNotThrow(() => checkScenarioState({ scenario: 'x', contract, tx, hidden: {}, bidDeadline: 1, spentWei: '5', done: true }, { scenario: 'x', contract, absent }));
  }
});

test('nofill excludes the absent bidder', () => {
  const all = labels([3], {}, fresh);
  assert.ok(!all.some((l) => l.includes('dealer3') || l === 'bid:3'));
  const tx = txOf(['merchant:faucet', 'merchant:operator', 'dealer1:faucet', 'dealer1:operator', 'dealer2:faucet', 'dealer2:operator', 'open', 'bid:1']);
  const n = remainingNeeds([3], tx, { ...fresh, dealer2: true }, 1n);
  assert.deepEqual(n, { dealer2: G.bid + G.revoke, merchant: G.close + G.settle + G.revoke, dealer1: G.revoke });
  assert.throws(() => checkScenarioState({ scenario: 'nofill', contract, tx: { 'bid:3': h(1) }, hidden: {} }, { scenario: 'nofill', contract, absent: [3] }), /unknown step bid:3/);
});

test('state validation runs before quoting', () => {
  const ok = { scenario: 'fill', contract, absent: [] };
  assert.doesNotThrow(() => checkScenarioState({ scenario: 'fill', contract }, ok));
  assert.throws(() => checkScenarioState({ scenario: 'fill', contract: addr }, ok), /another deployment/);
  assert.throws(() => checkScenarioState({ scenario: 'fill', contract, tx: { open: 'nope' }, hidden: {}, bidDeadline: 1 }, ok), /invalid hash/);
  assert.throws(() => checkScenarioState({ scenario: 'fill', contract, tx: { open: h(1) }, bidDeadline: 1 }, ok), /predates hidden/);
  assert.throws(() => checkScenarioState({ scenario: 'fill', contract, tx: { open: h(1) }, hidden: {} }, ok), /bid deadline/);
  assert.throws(() => checkScenarioState({ scenario: 'fill', contract, spentWei: '-1' }, ok), /spentWei/);
});

test('sponsor top-ups are recognised in current and older label forms', () => {
  assert.equal(sponsored({ [sponsorLabel(addr)]: h(1) }, addr), true);
  assert.equal(sponsored({ [`sponsor:2:${addr}`]: h(1) }, addr.toUpperCase().replace('0X', '0x')), true);
  assert.equal(sponsored({ 'merchant:faucet': h(1) }, addr), false);
});

// ---------------------------------------------------------- offline mocks

const M = '0x' + '01'.repeat(20);
const D = ['0x' + '02'.repeat(20), '0x' + '03'.repeat(20), '0x' + '04'.repeat(20)];
const OTHER = '0x' + '09'.repeat(20);
let nextHash = 0x1000;

function mockProvider({ txs = {}, now = 1_000, balances = {} } = {}) {
  const calls = { getTransaction: 0, getBalance: 0, waited: [] };
  return {
    calls,
    async getTransaction(hash) {
      calls.getTransaction++;
      return txs[hash] ?? null;
    },
    async getBlock() {
      return { timestamp: now };
    },
    async getBalance(a) {
      calls.getBalance++;
      return balances[a] ?? 0n;
    },
    async waitForTransaction(hash) {
      calls.waited.push(hash);
      return { status: 1, hash, blockNumber: 1 };
    },
  };
}

function mockSigner(address, gas = 21_000n) {
  const sent = [];
  return {
    address,
    sent,
    async estimateGas() {
      return gas;
    },
    async sendTransaction(req) {
      sent.push(req);
      return { hash: h(nextHash++) };
    },
  };
}

const sender = (state, { provider = mockProvider(), price = 10n, limit = 10n ** 18n } = {}) => {
  let saves = 0;
  const s = new Sender({ provider, state, save: () => saves++, price, limit });
  return Object.assign(s, { saves: () => saves });
};

const quote = (state, over = {}) =>
  quoteScenario({
    provider: mockProvider(),
    state,
    scenario: 'fill',
    contract,
    absent: [],
    merchant: M,
    dealers: D,
    isOperator: async () => false,
    price: 1n,
    limit: 10n ** 18n,
    sponsor: { address: OTHER },
    out: () => {},
    ...over,
  });

const GAS_LIMIT = 25_200n; // 21_000 estimate plus 20%

// ---------------------------------------------------------- spend tracking

test('a send counts gas plus value exactly once, also on resume', async () => {
  const state = {};
  const s = sender(state);
  const signer = mockSigner(OTHER);
  const label = sponsorLabel(M);
  await s.run(label, signer, async () => ({ to: M, value: 500n }));
  const cost = GAS_LIMIT * 10n + 500n;
  assert.equal(state.spentWei, cost.toString());
  assert.equal(state.spentBy[label], cost.toString());
  assert.equal(signer.sent.length, 1);
  assert.equal(signer.sent[0].gasPrice, 10n);
  await s.run(label, signer, () => assert.fail('resent'));
  await sender(state).run(label, signer, () => assert.fail('resent'));
  assert.equal(state.spentWei, cost.toString());
  assert.equal(signer.sent.length, 1);
  assert.equal(s.saves(), 1);
});

test('a send whose gas plus value would pass BLINDFILL_MAX_TBNB is never sent', async () => {
  const state = { spentWei: '100' };
  const signer = mockSigner(OTHER);
  const limit = 100n + GAS_LIMIT * 10n + 500n;
  await assert.rejects(sender(state, { limit: limit - 1n }).run(sponsorLabel(M), signer, async () => ({ to: M, value: 500n })), /exceed BLINDFILL_MAX_TBNB/);
  assert.equal(signer.sent.length, 0);
  assert.deepEqual(state.tx, {});
  assert.equal(state.spentWei, '100');
  await sender(state, { limit }).run(sponsorLabel(M), signer, async () => ({ to: M, value: 500n }));
  assert.equal(state.spentWei, limit.toString());
});

test('changed gas price on resume re-quotes what is left at the new price', async () => {
  const done = ['merchant:faucet', 'merchant:operator', 'dealer1:faucet', 'dealer1:operator', 'dealer2:faucet',
    'dealer2:operator', 'dealer3:faucet', 'dealer3:operator', 'open', 'bid:1', 'bid:2', 'bid:3'];
  const state = { scenario: 'fill', contract, tx: txOf(done), hidden: {}, bidDeadline: 5_000, spentWei: '1000', merchant: M, dealers: D };
  const left = G.close + G.settle + G.revoke + 3n * G.revoke;
  const balances = Object.fromEntries([M, ...D].map((a) => [a, 10n ** 18n]));
  const provider = mockProvider({ balances });
  const atOne = await quote(state, { provider, price: 1n, limit: 1000n + left });
  assert.equal(atOne.total, left);
  await assert.rejects(quote(state, { provider, price: 3n, limit: 1000n + left }), /Quote exceeds/);
  const atThree = await quote(state, { provider, price: 3n, limit: 1000n + left * 3n });
  assert.equal(atThree.total, left * 3n);
  // The send itself is charged at the new price.
  const s = sender(state, { price: 3n });
  await s.run('close', mockSigner(M), async () => ({ to: contract, data: '0x' }));
  assert.equal(state.spentWei, (1000n + GAS_LIMIT * 3n).toString());
});

test('initial quote includes sponsor top-up principal and top-up gas', async () => {
  const state = { scenario: 'fill', contract };
  const q = await quote(state, { price: 2n });
  const needs = remainingNeeds([], {}, fresh, 2n);
  const total = Object.values(needs).reduce((a, b) => a + b, 0n);
  assert.equal(q.total, total);
  assert.equal(q.topUps.length, 4);
  assert.equal(q.topUpGas, 4n * G.topup * 2n);
  assert.equal(q.topUpTotal, (total * 15n) / 10n);
  const exact = q.total + q.topUpGas + q.topUpTotal;
  await assert.doesNotReject(quote(state, { price: 2n, limit: exact }));
  await assert.rejects(quote(state, { price: 2n, limit: exact - 1n }), /Quote exceeds/);
  await assert.rejects(quote(state, { price: 2n, sponsor: null }), /lack tBNB/);
});

// ---------------------------------------------------------- legacy sponsor state

test('legacy sponsor top-ups add their principal from provider.getTransaction once', async () => {
  for (const label of [sponsorLabel(M), `sponsor:2:${M}`]) {
    const state = { scenario: 'fill', contract, tx: { [label]: h(1) }, spentWei: '100' };
    const provider = mockProvider({ txs: { [h(1)]: { hash: h(1), from: OTHER, to: M, value: 7_000n } } });
    const before = structuredClone(state);
    const q = await quote(state, { provider });
    assert.deepEqual(state, before, 'quote does not change the state');
    assert.deepEqual(q.legacy, [{ label, value: 7_000n }]);
    assert.equal(q.spent, 7_100n);
    await assert.rejects(quote(state, { provider, limit: 7_100n }), /Quote exceeds/);
    applyQuote(state, q);
    applyQuote(state, q);
    assert.equal(state.spentWei, '7100');
    assert.equal(state.spentBy[label], '7000');
    assert.deepEqual(await legacySponsorSpend(provider, state), []);
    assert.doesNotThrow(() => checkScenarioState(state, { scenario: 'fill', contract, absent: [] }));
  }
});

test('legacy sponsor top-ups fail closed when the RPC lacks the transaction or its value', async () => {
  const state = { scenario: 'fill', contract, tx: { [sponsorLabel(M)]: h(1) }, spentWei: '100' };
  await assert.rejects(quote(state), /did not return .* with its value/);
  const noValue = mockProvider({ txs: { [h(1)]: { from: OTHER, to: M } } });
  await assert.rejects(quote(state, { provider: noValue }), /did not return/);
  const wrongTo = mockProvider({ txs: { [h(1)]: { from: OTHER, to: D[0], value: 1n } } });
  await assert.rejects(quote(state, { provider: wrongTo }), /does not pay/);
});

// ---------------------------------------------------------- wallets

test('changed or reordered wallets are rejected before anything is read or sent', async () => {
  const state = { scenario: 'fill', contract, tx: txOf(['merchant:faucet']), merchant: M, dealers: D };
  for (const change of [{ dealers: [D[1], D[0], D[2]] }, { merchant: OTHER }, { dealers: [D[0], D[1], OTHER] }]) {
    const provider = mockProvider();
    let operatorReads = 0;
    const isOperator = async () => (operatorReads++, false);
    await assert.rejects(quote(state, { provider, isOperator, ...change }), /other merchant or dealer wallets/);
    assert.equal(provider.calls.getBalance + operatorReads, 0);
  }
  const ok = await quote(state);
  assert.deepEqual(ok.wallets, { merchant: M, dealers: D });
  assert.throws(() => checkScenarioState({ ...state, dealers: [D[0]] }, { scenario: 'fill', contract, absent: [] }), /invalid wallet/);
});

test('legacy state without wallets is checked against saved senders and then persisted', async () => {
  const tx = { 'merchant:faucet': h(1), 'dealer2:faucet': h(2), [sponsorLabel(D[0])]: h(3) };
  const state = { scenario: 'fill', contract, tx, spentBy: { [sponsorLabel(D[0])]: '1' } };
  const txs = { [h(1)]: { from: M }, [h(2)]: { from: D[1] } };
  const before = structuredClone(state);
  const q = await quote(state, { provider: mockProvider({ txs }) });
  assert.deepEqual(state, before);
  applyQuote(state, q);
  assert.equal(state.merchant, M);
  assert.deepEqual(state.dealers, D);
  // Dealers swapped against the saved senders.
  await assert.rejects(quote(before, { provider: mockProvider({ txs }), dealers: [D[1], D[0], D[2]] }), /other merchant or dealer wallets/);
  // A saved transaction the RPC cannot return fails closed.
  await assert.rejects(quote(before, { provider: mockProvider({ txs: { [h(1)]: { from: M } } }) }), /did not return dealer2:faucet/);
  // A top-up to an address that is no longer a role.
  const stray = { scenario: 'fill', contract, tx: { [sponsorLabel(OTHER)]: h(4) }, spentBy: { [sponsorLabel(OTHER)]: '1' } };
  await assert.rejects(quote(stray), /other merchant or dealer wallets/);
});

test('legacy state with a saved open checks its destination and ordered dealer list, absent slot included', async () => {
  const openData = (dealers) => new Interface(BLINDFILL_ABI).encodeFunctionData('open', [dealers, 5_000, ZeroHash, '0x']);
  const tx = { 'merchant:faucet': h(1), 'dealer1:faucet': h(2), 'dealer2:faucet': h(3), open: h(4) };
  const state = { scenario: 'nofill', contract, tx, hidden: {}, bidDeadline: 5_000 };
  const chain = (open) => mockProvider({ txs: { [h(1)]: { from: M }, [h(2)]: { from: D[0] }, [h(3)]: { from: D[1] }, [h(4)]: { from: M, ...open } } });
  const nofill = (provider, over = {}) => quote(state, { provider, scenario: 'nofill', absent: [3], ...over });
  const honest = { to: contract, data: openData(D) };

  const q = await nofill(chain(honest));
  assert.deepEqual(q.wallets, { merchant: M, dealers: D });
  // Dealer 3 never sent anything, so only the open call reveals a changed or reordered absent slot.
  await assert.rejects(nofill(chain(honest), { dealers: [D[0], D[1], OTHER] }), /other merchant or dealer wallets/);
  await assert.rejects(nofill(chain({ to: contract, data: openData([D[0], D[2], D[1]]) })), /other merchant or dealer wallets/);
  await assert.rejects(nofill(chain({ to: OTHER, data: openData(D) })), /other merchant or dealer wallets/);
  await assert.rejects(nofill(chain({ to: contract, data: '0x1234' })), /other merchant or dealer wallets/);
  await assert.rejects(nofill(chain({ to: contract, data: new Interface(BLINDFILL_ABI).encodeFunctionData('close', [1]) })), /other merchant or dealer wallets/);
  await assert.rejects(nofill(chain({ to: contract })), /did not return the destination and input of open/);
  await assert.rejects(nofill(chain({ data: openData(D) })), /did not return the destination and input of open/);
});

// ---------------------------------------------------------- operator approval

test('expired operator approval budgets and plans a renewal under a new label', () => {
  const tx = txOf(['merchant:faucet', 'merchant:operator']);
  assert.deepEqual(labels([], tx, fresh).filter((l) => l.startsWith('merchant:operator')), ['merchant:operator', 'merchant:operator:2']);
  assert.equal(remainingNeeds([], tx, fresh, 1n).merchant, G.operator + G.open + G.close + G.settle + G.revoke);
  assert.deepEqual(labels([], tx, { ...fresh, merchant: true }).filter((l) => l.startsWith('merchant:operator')), ['merchant:operator']);
  // Completed pulls never renew.
  assert.ok(!labels([], { ...tx, open: h(9) }, fresh).some((l) => l.startsWith('merchant:operator')));
  const ok = { scenario: 'fill', contract, absent: [] };
  assert.doesNotThrow(() => checkScenarioState({ scenario: 'fill', contract, tx: { ...tx, 'merchant:operator:2': h(5) } }, ok));
  assert.throws(() => checkScenarioState({ scenario: 'fill', contract, tx: { ...tx, 'merchant:operator:3': h(5) } }, ok), /out-of-order/);
  assert.throws(() => checkScenarioState({ scenario: 'fill', contract, tx: { 'merchant:operator:2': h(5) } }, ok), /out-of-order/);
  assert.throws(() => checkScenarioState({ scenario: 'nofill', contract, tx: { 'dealer3:operator': h(1), 'dealer3:operator:2': h(5) } }, { scenario: 'nofill', contract, absent: [3] }), /unknown step/);
});

test('ensureOperator rechecks after a saved approval confirms and renews once, resumably', async () => {
  const state = { tx: txOf(['merchant:faucet', 'merchant:operator']) };
  const provider = mockProvider();
  const signer = mockSigner(M);
  let approved = false;
  const isOperator = async () => approved;
  const request = async () => {
    approved = true;
    return { to: contract, data: '0x01' };
  };
  assert.equal(await ensureOperator({ sender: sender(state, { provider }), role: 'merchant', signer, isOperator, request }), true);
  assert.deepEqual(provider.calls.waited.slice(0, 1), [state.tx['merchant:operator']]);
  assert.ok(state.tx['merchant:operator:2']);
  assert.equal(state.spentBy['merchant:operator:2'], (GAS_LIMIT * 10n).toString());
  assert.equal(signer.sent.length, 1);
  // Resume with approval holding: the renewal is awaited, nothing is sent.
  assert.equal(await ensureOperator({ sender: sender(state), role: 'merchant', signer, isOperator, request }), false);
  assert.equal(signer.sent.length, 1);
  // Expired again later: a further distinct label.
  approved = false;
  await ensureOperator({ sender: sender(state), role: 'merchant', signer, isOperator, request });
  assert.ok(state.tx['merchant:operator:3']);
  assert.equal(signer.sent.length, 2);
});

test('ensureOperator does nothing once the pull was sent and fails when approval never holds', async () => {
  const signer = mockSigner(D[0]);
  let reads = 0;
  const done = { tx: { 'bid:1': h(1) } };
  assert.equal(await ensureOperator({ sender: sender(done), role: 'dealer1', signer, isOperator: async () => (reads++, false), request: () => assert.fail('sent') }), false);
  assert.equal(reads + signer.sent.length, 0);
  const state = { tx: {} };
  await assert.rejects(
    ensureOperator({ sender: sender(state), role: 'dealer1', signer, isOperator: async () => false, request: async () => ({ to: contract, data: '0x' }) }),
    /dealer1:operator: operator approval still missing/,
  );
  assert.ok(state.tx['dealer1:operator']);
});

test('quote budgets a renewal when a saved approval no longer holds', async () => {
  const state = { scenario: 'fill', contract, tx: txOf(['merchant:faucet', 'merchant:operator']), merchant: M, dealers: D };
  const provider = mockProvider({ txs: {} });
  const q = await quote(state, { provider, isOperator: async (role) => role !== 'merchant' });
  assert.ok(q.steps.some((s) => s.label === 'merchant:operator:2'));
  assert.equal(q.needs.merchant, G.operator + G.open + G.close + G.settle + G.revoke);
  assert.equal(q.needs.dealer1, G.faucet + G.bid + G.revoke);
});

// ---------------------------------------------------------- bid deadline

test('a bid missed at the deadline is never attempted and recovery is explained', async () => {
  const tx = txOf(['open', 'bid:1']);
  assert.deepEqual(missedBids([], tx, 1_000, 1_000 - BID_MARGIN - 1), []);
  assert.deepEqual(missedBids([], tx, 1_000, 1_000 - BID_MARGIN), [2, 3]);
  assert.deepEqual(missedBids([3], tx, 1_000, 2_000), [2]);
  assert.deepEqual(missedBids([], {}, 1_000, 2_000), []);
  const state = { scenario: 'fill', contract, tx, hidden: {}, bidDeadline: 1_000, orderId: '7', merchant: M, dealers: D };
  const provider = mockProvider({ now: 1_000 });
  await assert.rejects(quote(state, { provider }), (e) => {
    assert.match(e.message, /order 7 has closed/);
    assert.match(e.message, /before bid:2, bid:3 was sent/);
    assert.match(e.message, /no bid was attempted/);
    assert.match(e.message, /close and settle .* expire .* remove scenario-fill\.local\.json/);
    return true;
  });
  assert.equal(provider.calls.getBalance, 0);
  assert.match(missedBidError('fill', [2], { tx, bidDeadline: 1 }).message, new RegExp(`opened in ${tx.open}`));
});

// ---------------------------------------------------------- dry run

test('a fresh dry-run quote leaves the state untouched', async () => {
  const state = { scenario: 'fill', contract };
  const before = structuredClone(state);
  await quote(state);
  assert.deepEqual(state, before);
});
