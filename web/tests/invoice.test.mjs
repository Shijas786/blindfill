import test from 'node:test';
import assert from 'node:assert/strict';
import { getEvidence, invoiceFingerprint } from '../chain.js';
import { recordsToEvents, initialState, reduce, visible, TOTAL_STEPS } from '../js/demo-state.js';
import { parseAmount, formatShare, formatUsd } from '../js/money.js';
import { runLive } from '../js/demo-api.js';
import { normalizeRecord, explorerTxUrl, explorerAddressUrl } from '../js/evidence.js';
import { cleanRecord } from '../../scripts/lib.mjs';

const records = await getEvidence();
const [first, inflated, repledged] = records;
const events = recordsToEvents(records);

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

test('replay keeps the pledge open through both refusals, then proves repayment', () => {
  assert.equal(BigInt(inflated.demo.claimed), BigInt(first.demo.books) * 10n);
  assert.equal(repledged.demo.number, first.demo.number);
  assert.ok(repledged.lenders.every((a) => !first.lenders.includes(a)));
  const before = events.slice(0, -4).reduce(reduce, initialState());
  assert.equal(before.pledged, true);
  assert.equal(before.flows.honest.verdict, 'funded');
  assert.equal(before.flows.inflated.reason, 1);
  assert.equal(before.flows.repledged.reason, 2);
  const final = events.reduce(reduce, initialState());
  assert.equal(final.pledged, false);
  assert.equal(final.done, TOTAL_STEPS);
  assert.equal(final.flows.honest.verdict, 'repaid');
  assert.equal(reduce(final, events.at(-1)).done, TOTAL_STEPS);
});

test('public role never gets a private field, even when a grant is illustrated', () => {
  const { honest, inflated } = events.reduce(reduce, initialState()).flows;
  assert.deepEqual(visible('public', 'honest', honest), {});
  assert.deepEqual(visible('lender', 'inflated', inflated), {});
  assert.equal(visible('customer', 'inflated', inflated).reason, 1);
  assert.equal(visible('supplier', 'honest', honest).maxFee, first.demo.maxFee);
  assert.deepEqual(Object.keys(visible('auditor', 'honest', honest)), ['claimed', 'fee', 'advance']);
});

test('reject non-testnet links and omit private configuration from exported records', () => {
  assert.equal(explorerTxUrl(first.txs.submit, 56), null);
  assert.equal(explorerAddressUrl(first.supplier + '/wrong'), null);
  assert.equal(normalizeRecord({ ...first, txs: {} }).valid, false);
  assert.deepEqual(cleanRecord({ ...first, other: 'local', demo: { ...first.demo, private: true } }), first);
});

test('live client resumes from the event cursor and explains replay on failure', async () => {
  const seen = [];
  const replies = [{ runId: 'run' }, { state: 'running', events: events.slice(0, 3) },
    { state: 'done', events: events.slice(3), records }];
  const fetcher = async (url) => {
    if (replies.length === 1) assert.ok(url.endsWith('?after=3'));
    return Response.json(replies.shift());
  };
  const result = await runLive({ delay: 0, fetcher, onEvent: (e) => seen.push(e) });
  assert.deepEqual(result, records);
  assert.deepEqual(seen, events);
  await assert.rejects(runLive({ fetcher: async () => Response.json({ code: 'out_of_gas' }, { status: 503 }) }), /out of test gas.*recorded run/);
});
