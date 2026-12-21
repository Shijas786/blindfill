import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePrice, formatUsd, formatRate, amountInWords, formatPlain } from '../js/money.js';
import {
  SCENARIOS, createRound, resolveMatch, computeSettlement, createLedger, publicLots, bestFundedRival,
  projectOutcome, lotOutcome, receiptLines, resultSummary, viewFor, ROLES, NOTIONAL_CENTS,
  bestEligibleRival, projectQuote, rivalComparison, bestRivalFact, quoteActionStatus, rivalActionHints,
} from '../js/auction.js';
import {
  explorerTxUrl, explorerAddressUrl, normalizeRecord, normalizeVerification, normalizeDeployment, classifyError,
} from '../js/evidence.js';

const seq = (...vals) => { let i = 0; return () => vals[i++ % vals.length]; };

test('parsePrice handles dollars and cents in integer math', () => {
  assert.deepEqual(parsePrice('108.42'), { ok: true, cents: 10842, error: null });
  assert.equal(parsePrice('$108.4').cents, 10840);
  assert.equal(parsePrice('108.').cents, 10800);
  assert.equal(parsePrice('.07').cents, 7);
  assert.equal(parsePrice(' 999.99 ').cents, 99999);
  for (const bad of ['', '0', '0.00', '108.421', '1000', 'abc', '-1', '1.2.3', '10 8']) {
    assert.equal(parsePrice(bad).ok, false, bad);
  }
  assert.match(parsePrice('108.421').error, /two decimal/);
  assert.match(parsePrice('1000').error, /999\.99/);
});

test('formatting', () => {
  assert.equal(formatUsd(10842), '$108.42');
  assert.equal(formatUsd(-1, { sign: true }), '\u2212$0.01');
  assert.equal(formatUsd(8, { sign: true }), '+$0.08');
  assert.equal(formatUsd(0, { sign: true }), '\u00B1$0.00');
  assert.equal(formatRate(10842), '1.0842');
  assert.equal(formatRate(9), '0.0009');
  assert.equal(formatPlain(30000), '300.00');
  assert.equal(amountInWords(10850), 'One hundred eight and 50/100 USDC');
  assert.equal(amountInWords(1), 'Zero and 01/100 USDC');
});

test('match: lowest funded positive quote at or under cap wins, earlier slot wins ties', () => {
  const cap = 10900;
  let m = resolveMatch({ capCents: cap, quotes: [{ slot: 1, priceCents: 10842, funded: true }, { slot: 2, priceCents: 10857, funded: true }, { slot: 3, priceCents: 10841, funded: true }] });
  assert.equal(m.winnerSlot, 3); assert.equal(m.clearingCents, 10841);
  m = resolveMatch({ capCents: cap, quotes: [{ slot: 1, priceCents: 10842, funded: true }, { slot: 2, priceCents: 10857, funded: true }, { slot: 3, priceCents: 10842, funded: true }] });
  assert.equal(m.winnerSlot, 1);
  assert.equal(m.outcomes[2].reason, 'tie-later-slot');
  // cap is inclusive
  m = resolveMatch({ capCents: cap, quotes: [{ slot: 1, priceCents: 10901, funded: true }, { slot: 2, priceCents: 10900, funded: true }] });
  assert.equal(m.winnerSlot, 2);
  // unfunded and non-positive never count
  m = resolveMatch({ capCents: cap, quotes: [{ slot: 1, priceCents: 100, funded: false }, { slot: 2, priceCents: 0, funded: true }, { slot: 3, priceCents: 10899, funded: true }] });
  assert.equal(m.winnerSlot, 3);
  assert.deepEqual(m.outcomes.map((o) => o.reason), ['unfunded', 'non-positive', 'winner']);
  // no fill
  m = resolveMatch({ capCents: 10500, quotes: [{ slot: 1, priceCents: 10850, funded: true }, { slot: 2, priceCents: 10420, funded: false }, { slot: 3, priceCents: 10501, funded: true }] });
  assert.equal(m.filled, false); assert.equal(m.winnerSlot, null);
});

test('settlement conserves value and refunds losers', () => {
  const quotes = [{ slot: 1, priceCents: 10842, funded: true }, { slot: 2, priceCents: 10857, funded: false }, { slot: 3, priceCents: 10841, funded: true }];
  const match = resolveMatch({ quotes, capCents: 10900 });
  const s = computeSettlement({ quotes, capCents: 10900, match });
  assert.equal(s.requester.paidUsd + s.requester.refundUsd, 10900);
  assert.equal(s.requester.refundUsd, 59);
  assert.equal(s.dealers[3].receivedUsd, 10841);
  assert.equal(s.dealers[1].refundMeur, NOTIONAL_CENTS);
  assert.equal(s.dealers[2].escrowMeur, 0);
  const nf = resolveMatch({ quotes, capCents: 10000 });
  const s2 = computeSettlement({ quotes, capCents: 10000, match: nf });
  assert.equal(s2.requester.refundUsd, 10000);
  assert.ok(Object.values(s2.dealers).every((d) => d.refundMeur === d.escrowMeur));
});

test('scenarios behave as labelled', () => {
  const l = createLedger();
  const fixed = createRound({ mode: 'public', scenarioId: 'fixed', number: 1 });
  assert.equal(l.settle(fixed, SCENARIOS.fixed.suggestedCents).receipt.match.winnerSlot, 1);
  const tie = createRound({ mode: 'public', scenarioId: 'tie', number: 2 });
  const tr = l.settle(tie, SCENARIOS.tie.suggestedCents).receipt;
  assert.equal(tr.match.winnerSlot, 1);
  assert.equal(tr.match.outcomes[2].reason, 'tie-later-slot');
  const nf = createRound({ mode: 'public', scenarioId: 'nofill', number: 3 });
  assert.equal(l.settle(nf, SCENARIOS.nofill.suggestedCents).receipt.match.filled, false);
  const nf2 = createRound({ mode: 'public', scenarioId: 'nofill', number: 4 });
  assert.equal(l.settle(nf2, 10500).receipt.youWon, true, 'quoting exactly at the cap fills');
});

test('ledger settles each order once; replays never spend twice', () => {
  const l = createLedger();
  const r = createRound({ mode: 'public', scenarioId: 'fixed', number: 1 });
  const a = l.settle(r, 10841);
  assert.equal(a.replayed, false);
  const after = l.balances();
  assert.deepEqual(after, { meurCents: 20000, tusdCents: 10841 });
  const b = l.settle(r, 10841);
  assert.equal(b.replayed, true);
  assert.equal(b.receipt, a.receipt);
  const c = l.settle(r, 10001);
  assert.equal(c.replayed, true); assert.equal(c.priceChanged, true);
  assert.deepEqual(l.balances(), after);
  assert.equal(l.settledCount(), 1);
});

test('desk becomes unfunded after spending its escrow', () => {
  const l = createLedger();
  for (let n = 1; n <= 3; n++) assert.equal(l.settle(createRound({ mode: 'public', scenarioId: 'fixed', number: n }), 10800).receipt.youWon, true);
  const r4 = l.settle(createRound({ mode: 'public', scenarioId: 'fixed', number: 4 }), 10800).receipt;
  assert.equal(r4.funded, false); assert.equal(r4.youWon, false);
  assert.equal(r4.match.winnerSlot, 1);
  l.reset();
  assert.equal(l.balances().meurCents, 30000);
  assert.equal(l.settle(createRound({ mode: 'public', scenarioId: 'fixed', number: 4 }), 1).replayed, true, 'reset keeps settled orders final');
});

test('sealed rounds are fresh, and nothing rival or cap ever leaks', () => {
  const rng = seq(0.11, 0.73, 0.5, 0.92, 0.31, 0.64, 0.2);
  const s1 = createRound({ mode: 'sealed', number: 5, rng });
  const s2 = createRound({ mode: 'sealed', number: 6 });
  assert.notEqual(s1.id, s2.id);
  assert.throws(() => bestFundedRival(s1));
  assert.throws(() => projectOutcome(s1, 10800, true));
  for (const lot of publicLots(s1)) {
    assert.equal('priceCents' in lot, false); assert.equal('funded' in lot, false);
  }
  // Exercise win, lose and no-fill paths with many random sealed rounds.
  let seen = new Set();
  for (let i = 0; i < 400; i++) {
    const round = createRound({ mode: 'sealed', number: 100 + i });
    const l = createLedger();
    const mine = 10800 + (i % 170);
    const secret = [round.capCents, ...round.rivals.map((r) => r.priceCents)].filter((c) => c !== mine).map((c) => formatUsd(c));
    const { receipt } = l.settle(round, mine);
    seen.add(receipt.youWon ? 'won' : receipt.match.filled ? 'lost' : 'nofill');
    const strings = [
      ...receiptLines(round, receipt).flat(),
      ...Object.values(resultSummary(round, receipt)),
      ...[1, 2, 3].map((s) => lotOutcome(round, receipt, s).label),
      ...ROLES.flatMap((role) => viewFor(round, receipt, role.id).flatMap((row) => [row.value ?? '', row.note])),
    ].join(' | ');
    for (const s of secret) assert.equal(strings.includes(s), false, `leaked ${s} in round ${round.id}`);
    for (const role of ROLES) {
      for (const row of viewFor(round, receipt, role.id)) {
        if (row.access !== 'visible') assert.equal(row.value, null);
      }
    }
  }
  assert.deepEqual([...seen].sort(), ['lost', 'nofill', 'won']);
});

test('public views show everything; captions explain reasons', () => {
  const round = createRound({ mode: 'public', scenarioId: 'fixed', number: 9 });
  const { receipt } = createLedger().settle(round, 10850);
  assert.equal(lotOutcome(round, receipt, 1).label, 'Filled at $108.42');
  assert.equal(lotOutcome(round, receipt, 3).label, 'Outbid by $0.08');
  const rows = viewFor(round, receipt, 'public');
  assert.ok(rows.every((r) => r.access === 'visible'));
  assert.match(resultSummary(round, receipt).detail, /\$0\.08 too high/);
});

test('sealed hidden rows say hidden in this simulation, never encrypted tab memory', () => {
  const round = createRound({ mode: 'sealed', number: 42 });
  const { receipt } = createLedger().settle(round, 10830);
  const hidden = [];
  for (const role of ROLES) {
    for (const row of viewFor(round, receipt, role.id)) {
      if (row.access === 'hidden') hidden.push(`${role.id}: ${row.field} ${row.note}`);
    }
  }
  assert.ok(hidden.length > 0, 'sealed rounds produce hidden rows');
  for (const note of hidden) {
    assert.match(note, /Hidden in this simulation/, note);
    assert.match(note, /Zama FHE/, note);
  }
});

test('sealed win summary states the rule without claiming two prices were beaten', () => {
  // cap 108.15; slot 01 quotes 109.64 (over cap); slot 02 quotes 108.09 unfunded, tying your price.
  const round = createRound({ mode: 'sealed', number: 7, rng: seq(0, 0.99, 0.5, 0.06, 0.05, 0.3) });
  assert.equal(round.capCents, 10815);
  assert.deepEqual(round.rivals.map((r) => [r.priceCents, r.funded]), [[10964, true], [10809, false]]);
  const { receipt } = createLedger().settle(round, 10809);
  assert.equal(receipt.youWon, true);
  assert.deepEqual(receipt.match.outcomes.map((o) => o.reason), ['above-cap', 'unfunded', 'winner']);
  const sum = resultSummary(round, receipt);
  assert.doesNotMatch(sum.detail, /beat/i);
  assert.match(sum.detail, /lowest funded quote at or under the hidden cap/);
  for (const secret of ['$108.15', '$109.64']) assert.equal(`${sum.title} ${sum.detail}`.includes(secret), false);
});

test('public no-fill: Match and Undercut never claim a win or lead over cap', () => {
  const round = createRound({ mode: 'public', scenarioId: 'nofill', number: 1 });
  assert.equal(bestFundedRival(round).priceCents, 10850);
  assert.equal(bestEligibleRival(round), null);
  for (const [kind, price] of [['match', 10850], ['undercut', 10849]]) {
    assert.equal(projectOutcome(round, price, true).filled, false);
    const [label, value, tone] = rivalComparison(round, price, true);
    assert.equal(label, 'vs best eligible rival');
    assert.equal(value, 'No eligible rival \u00B7 over cap, cannot count');
    assert.equal(tone, 'bad');
    const status = quoteActionStatus(round, kind, price, true);
    assert.doesNotMatch(status, /wins|leading|fill at/i);
    assert.match(status, /over the \$105\.00 cap, so it cannot count\. Nothing would fill\.$/);
    assert.equal(projectQuote(round, price, true).result, 'No fill');
  }
  assert.deepEqual(bestRivalFact(round), ['Best eligible rival', 'None \u00B7 slot 01 is over cap']);
  const hints = rivalActionHints(round, true);
  assert.match(hints.match, /\(over cap, cannot count\)$/);
  assert.match(hints.undercut, /\(over cap, cannot count\)$/);
  assert.equal(rivalComparison(round, 10500, true)[1], 'No eligible rival \u00B7 leading');
});

test('unfunded desk is never shown as leading or tying for the win', () => {
  const round = createRound({ mode: 'public', scenarioId: 'fixed', number: 1 });
  assert.equal(projectOutcome(round, 10841, false).winnerSlot, 1);
  assert.deepEqual(rivalComparison(round, 10841, false), ['vs best eligible rival', '\u2212$0.01 vs slot 01 \u00B7 unfunded, cannot count', 'bad']);
  const status = quoteActionStatus(round, 'undercut', 10841, false);
  assert.match(status, /cannot count\. Slot 01 would fill at \$108\.42\.$/);
  assert.doesNotMatch(rivalActionHints(round, false).undercut, /leading/);
  const tie = createRound({ mode: 'public', scenarioId: 'tie', number: 1 });
  assert.match(quoteActionStatus(tie, 'match', 10790, false), /unfunded|cannot count/);
});

test('Match and Undercut keep their prices; funded statuses follow the match', () => {
  const fixed = createRound({ mode: 'public', scenarioId: 'fixed', number: 1 });
  assert.equal(quoteActionStatus(fixed, 'undercut', 10841, true),
    'Undercut to $108.41. Lowest eligible quote, so you would fill at $108.41. In a public market, the last dealer always gets this option.');
  assert.equal(quoteActionStatus(fixed, 'match', 10842, true), 'Matched $108.42. A tie goes to the earlier slot, so Slot 01 would fill.');
  assert.deepEqual(rivalComparison(fixed, 10842, true), ['vs best eligible rival', '\u00B1$0.00 vs slot 01 \u00B7 tie, slot 01 wins', 'bad']);
  assert.deepEqual(rivalComparison(fixed, 10841, true), ['vs best eligible rival', '\u2212$0.01 vs slot 01 \u00B7 leading', 'good']);
  assert.deepEqual(bestRivalFact(fixed), ['Best eligible rival', '$108.42 \u00B7 slot 01']);
});

test('comparison facts, hints and statuses never contradict projectOutcome', () => {
  for (const id of Object.keys(SCENARIOS)) {
    const round = createRound({ mode: 'public', scenarioId: id, number: 1 });
    for (let price = 10300; price <= 11000; price++) {
      for (const funded of [true, false]) {
        const m = projectOutcome(round, price, funded);
        const [, value, tone] = rivalComparison(round, price, funded);
        const status = quoteActionStatus(round, 'match', price, funded);
        const ctx = `${id} ${price} ${funded}`;
        assert.equal(/leading/.test(value), m.winnerSlot === 3, ctx);
        assert.equal(tone === 'good', m.winnerSlot === 3, ctx);
        assert.equal(/you would fill/.test(status), m.winnerSlot === 3, ctx);
        const named = value.match(/slot (\d\d) wins/);
        if (named) assert.equal(Number(named[1]), m.winnerSlot, ctx);
        const fills = status.match(/Slot (\d\d) (?:would fill|is lower)/);
        if (fills) assert.equal(Number(fills[1]), m.winnerSlot, ctx);
        if (!m.filled) assert.match(status, /Nothing would fill\.$/, ctx);
        if (!funded) assert.match(value, /unfunded, cannot count/, ctx);
      }
    }
  }
});

test('explorer links only for validated testnet hashes and addresses', () => {
  const h = `0x${'ab'.repeat(32)}`;
  const a = `0x${'12'.repeat(20)}`;
  assert.equal(explorerTxUrl(h), `https://testnet.bscscan.com/tx/${h}`);
  assert.equal(explorerTxUrl(h, 56), null);
  assert.equal(explorerTxUrl(`${h}/../x`), null);
  assert.equal(explorerTxUrl('javascript:alert(1)'), null);
  assert.equal(explorerAddressUrl(a, 97), `https://testnet.bscscan.com/address/${a}`);
  assert.equal(explorerAddressUrl(`${a}0`), null);
});

test('normalizes chain.js settlement records', () => {
  const h = (n) => `0x${n.repeat(64)}`;
  const a = (n) => `0x${n.repeat(40)}`;
  const raw = {
    scenario: 'fill', chainId: 97, contract: a('1'), orderId: '3', merchant: a('2'), dealers: [a('3'), a('4'), a('5')],
    winner: 2, winningDealer: a('4'), outcome: 'filled', absentSlots: [], openedAt: 1766300000, bidDeadline: 1766300900,
    settledAt: 1766301000, settledBlock: 123,
    txs: { open: h('a'), bids: [{ slot: 1, tx: h('b') }, { slot: 2, tx: h('c') }, { slot: 3, tx: h('d') }], close: h('e'), settle: h('f') },
  };
  const r = normalizeRecord(raw);
  assert.equal(r.valid, true);
  assert.equal(r.outcome, 'filled');
  assert.equal(r.winningDealer, a('4'));
  assert.equal(r.steps.length, 6);
  assert.equal(r.settledAt, 1766301000000);
  const bad = normalizeRecord({ ...raw, winner: 0, txs: { ...raw.txs, close: 'not-a-hash' } });
  assert.equal(bad.outcome, 'no-fill');
  assert.equal(bad.valid, false);
  assert.equal(bad.steps.find((s) => s.id === 'close').hash, null);
  assert.equal(normalizeRecord(null).valid, false);
  assert.equal(normalizeDeployment(null), null);
  assert.equal(normalizeDeployment({ blindFill: a('1'), eur: 'x', usd: a('3'), txs: {} }).contracts[1].address, null);
});

test('verification and error normalization', () => {
  const v = normalizeVerification({ ok: true, block: 9, checks: [{ label: 'A', ok: true }] });
  assert.equal(v.state, 'verified'); assert.match(v.message, /block 9/);
  const f = normalizeVerification({ ok: false, error: 'Order merchant matches', checks: [{ label: 'Order merchant matches', ok: false }] });
  assert.equal(f.state, 'failed'); assert.equal(f.checks[0].ok, false);
  assert.equal(normalizeVerification(undefined).state, 'unknown');
  assert.equal(classifyError(new Error('BlindFill is not deployed yet.')).kind, 'not-deployed');
  assert.equal(classifyError(Object.assign(new Error('x'), { code: 'TIMEOUT' })).kind, 'timeout');
  assert.equal(classifyError(new Error('Failed to fetch')).kind, 'network');
  assert.equal(classifyError(new Error('Failed to fetch dynamically imported module: chain.js')).kind, 'network');
});
