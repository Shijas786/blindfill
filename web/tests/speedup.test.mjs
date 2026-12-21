import test from 'node:test';
import assert from 'node:assert/strict';
import { makeError } from 'ethers';
import { repricedReceipt, send } from '../chain.js';

const FROM = '0x1111111111111111111111111111111111111111';
const TO = '0x2222222222222222222222222222222222222222';
const OTHER = '0x3333333333333333333333333333333333333333';
const H1 = '0x' + 'a1'.repeat(32);
const H2 = '0x' + 'b2'.repeat(32);
const DATA = '0xdeadbeef00';

const original = (over = {}) => ({ hash: H1, from: FROM, to: TO, nonce: 7, data: DATA, value: 0n, chainId: 97n, ...over });
const replacement = (over = {}) => ({ hash: H2, from: FROM, to: TO, nonce: 7, data: DATA, value: 0n, chainId: 97n, ...over });
const receipt = (over = {}) => ({ hash: H2, from: FROM, to: TO, status: 1, logs: [], ...over });

function replaced({ reason = 'repriced', cancelled, repl = replacement(), rcpt = receipt(), hash = repl.hash } = {}) {
  return makeError('transaction was replaced', 'TRANSACTION_REPLACED', {
    cancelled: cancelled ?? (reason === 'replaced' || reason === 'cancelled'),
    reason, replacement: repl, hash, receipt: rcpt,
  });
}

const pending = (tx, wait) => Promise.resolve({ ...tx, wait });
const throwing = (error) => async () => { throw error; };

test('send returns the receipt of a successful speed-up', async () => {
  const rcpt = receipt();
  const status = [];
  const got = await send(pending(original(), throwing(replaced({ rcpt }))), (s) => status.push(s));
  assert.equal(got, rcpt);
  assert.deepEqual(status, [`Submitted ${H1}`, `Sped up as ${H2}`]);
});

test('send still returns a normal mined receipt', async () => {
  const rcpt = { hash: H1, status: 1, logs: [] };
  assert.equal(await send(pending(original(), async () => rcpt)), rcpt);
});

test('send rejects a normal reverted receipt', async () => {
  await assert.rejects(send(pending(original(), async () => ({ hash: H1, status: 0 }))), /reverted/);
});

const rejected = {
  'a wallet cancellation': replaced({ reason: 'cancelled', repl: replacement({ to: FROM, data: '0x' }), rcpt: receipt({ to: FROM }) }),
  'an unrelated replacement': replaced({ reason: 'replaced', repl: replacement({ data: '0x01' }) }),
  'a repriced error flagged cancelled': replaced({ cancelled: true }),
  'a reverted repriced replacement': replaced({ rcpt: receipt({ status: 0 }) }),
  'a repriced replacement with no receipt': replaced({ rcpt: null }),
  'a replacement with different calldata': replaced({ repl: replacement({ data: '0xdeadbeef01' }) }),
  'a replacement to a different contract': replaced({ repl: replacement({ to: OTHER }), rcpt: receipt({ to: OTHER }) }),
  'a replacement from a different sender': replaced({ repl: replacement({ from: OTHER }), rcpt: receipt({ from: OTHER }) }),
  'a replacement with a different nonce': replaced({ repl: replacement({ nonce: 8 }) }),
  'a replacement with a different value': replaced({ repl: replacement({ value: 1n }) }),
  'a replacement on a different chain': replaced({ repl: replacement({ chainId: 56n }) }),
  'a receipt for a different transaction': replaced({ rcpt: receipt({ hash: '0x' + 'c3'.repeat(32) }) }),
  'an error hash that differs from the replacement': replaced({ hash: '0x' + 'c3'.repeat(32) }),
  'a receipt sent to a different contract': replaced({ rcpt: receipt({ to: OTHER }) }),
  'a "replacement" with the original hash': replaced({ repl: replacement({ hash: H1 }), rcpt: receipt({ hash: H1 }) }),
};

for (const [name, error] of Object.entries(rejected)) {
  test(`send rejects ${name}`, async () => {
    assert.equal(repricedReceipt(original(), error), null);
    await assert.rejects(send(pending(original(), throwing(error))));
  });
}

test('send rejects other wait errors', async () => {
  const error = makeError('timeout', 'TIMEOUT', { operation: 'wait' });
  assert.equal(repricedReceipt(original(), error), null);
  await assert.rejects(send(pending(original(), throwing(error))), /timeout/);
});

test('send passes wallet rejections through as friendly errors', async () => {
  await assert.rejects(send(Promise.reject(makeError('user rejected', 'ACTION_REJECTED', { action: 'sendTransaction', reason: 'rejected' }))), /rejected in the wallet/);
});
