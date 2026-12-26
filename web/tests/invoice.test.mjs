import test from 'node:test';
import assert from 'node:assert/strict';
import { getEvidence, invoiceFingerprint } from '../chain.js';
import { parseAmount, formatShare, formatUsd } from '../js/money.js';
import { normalizeRecord, explorerTxUrl, explorerAddressUrl } from '../js/evidence.js';
import { cleanRecord } from '../../scripts/lib.mjs';

const [first] = await getEvidence();

test('matching is stable across punctuation and case but scoped to customer and supplier', () => {
  const input = { ...first.demo, customer: first.customer };
  const original = invoiceFingerprint(input);
  assert.equal(original, invoiceFingerprint({ ...input, number: input.number.toLowerCase().replace('-', ' ') }));
  assert.notEqual(original, invoiceFingerprint({ ...input, customer: first.supplier }));
  assert.notEqual(original, invoiceFingerprint({ ...input, supplierName: 'Other' }));
  assert.throws(() => invoiceFingerprint({ ...input, supplierName: ' - ' }));
});

test('six-decimal accounting and format reject malformed user amounts', () => {
  for (const s of ['1,2', '1e3', '1.234', '-10', '0']) assert.equal(parseAmount(s).ok, false);
  assert.deepEqual(parseAmount('0', { allowZero: true }), { ok: true, units: 0n, error: null });
  for (const s of ['-1', '1e3']) assert.equal(parseAmount(s, { allowZero: true }).ok, false);
  assert.equal(parseAmount('25,000.10').units, 25000100000n);
  assert.equal(formatUsd(25000109999n), '$25,000.11');
  assert.equal(formatUsd(300367172n), '$300.37');
  assert.equal(formatUsd(21792632828n), '$21,792.63');
  assert.equal(formatShare(300367172n, 22093000000n), '1.36%');
  assert.equal(BigInt(first.demo.claimed), BigInt(first.demo.advance) + BigInt(first.demo.fee));
});

test('reject non-testnet links and omit private configuration from exported records', () => {
  assert.equal(explorerTxUrl(first.txs.submit, 56), null);
  assert.equal(explorerAddressUrl(first.supplier + '/wrong'), null);
  assert.equal(normalizeRecord({ ...first, txs: {} }).valid, false);
  assert.deepEqual(cleanRecord({ ...first, other: 'local', demo: { ...first.demo, private: true } }), first);
});
