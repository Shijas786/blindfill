import test from 'node:test';
import assert from 'node:assert/strict';
import { Sender } from '../../scripts/lib.mjs';

function deployment(state, limit) {
  const sent = [];
  const waited = [];
  const provider = {
    async waitForTransaction(hash) {
      waited.push(hash);
      return { status: 1, hash };
    },
  };
  const signer = {
    address: `0x${'09'.repeat(20)}`,
    async estimateGas() { return 21_000n; },
    async sendTransaction(request) {
      sent.push(request);
      return { hash: `0x${'01'.repeat(32)}` };
    },
  };
  let saves = 0;
  const sender = new Sender({ provider, state, save: () => saves++, price: 10n, limit });
  return { sent, waited, saves: () => saves, send: () => sender.run('deploy:blindfill', signer, async () => ({ value: 500n })) };
}

const cost = 25_200n * 10n + 500n;

test('a resumed deployment waits for the saved transaction without sending or charging twice', async () => {
  const state = {};
  const initial = deployment(state, cost);
  const receipt = await initial.send();
  await initial.send();
  assert.equal(initial.sent.length, 1);
  assert.equal(initial.sent[0].chainId, 97);
  assert.equal(initial.sent[0].gasPrice, 10n);
  assert.equal(initial.saves(), 1);
  assert.equal(state.spentBy['deploy:blindfill'], String(cost));
  const resumed = deployment(state, cost);
  await resumed.send();
  assert.deepEqual(resumed.waited, [receipt.hash]);
  assert.equal(resumed.sent.length, 0);
  assert.equal(state.spentWei, String(cost));
});

test('the gas estimate with margin and value must fit in the remaining deployment budget', async () => {
  const state = { spentWei: '100' };
  const over = deployment(state, cost + 99n);
  await assert.rejects(over.send(), /exceed BLINDFILL_MAX_TBNB/);
  assert.equal(over.sent.length, 0);
  assert.deepEqual(state.tx, {});
  assert.equal(state.spentWei, '100');
  await deployment(state, cost + 100n).send();
  assert.equal(state.spentWei, String(cost + 100n));
});
