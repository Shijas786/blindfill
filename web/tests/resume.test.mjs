import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCENARIO_GAS as G,
  checkScenarioState,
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
  assert.equal(remainingNeeds([], tx, fresh, 1n).dealer2, G.faucet + G.bid + G.revoke);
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
  const n = remainingNeeds([3], tx, fresh, 1n);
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
