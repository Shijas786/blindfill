import { formatUsd, formatMeur, formatRate, pad } from './money.js';

export const NOTIONAL_CENTS = 10000;
export const YOUR_SLOT = 3;
export const DEFAULT_BALANCE = Object.freeze({ meurCents: 30000, tusdCents: 0 });

export const DEALERS = Object.freeze({
  1: 'Aldine Markets',
  2: 'Corvo & Lisle',
  3: 'Your desk',
});

/** Fictional teaching fixtures. Public mode only. */
export const SCENARIOS = Object.freeze({
  fixed: Object.freeze({
    id: 'fixed',
    label: 'Fixed sample',
    blurb: 'Two funded rivals under a $109.00 cap. Find the price that wins by the smallest margin.',
    capCents: 10900,
    rivals: [{ slot: 1, priceCents: 10842, funded: true }, { slot: 2, priceCents: 10857, funded: true }],
    suggestedCents: 10850,
  }),
  tie: Object.freeze({
    id: 'tie',
    label: 'Tie case',
    blurb: 'Slot 01 sits at $107.90. Match it exactly and the earlier slot keeps the order.',
    capCents: 10900,
    rivals: [{ slot: 1, priceCents: 10790, funded: true }, { slot: 2, priceCents: 10850, funded: true }],
    suggestedCents: 10790,
  }),
  nofill: Object.freeze({
    id: 'nofill',
    label: 'No-fill case',
    blurb: 'A tight $105.00 cap. Slot 02 quoted low but never funded its escrow, so it cannot count.',
    capCents: 10500,
    rivals: [{ slot: 1, priceCents: 10850, funded: true }, { slot: 2, priceCents: 10420, funded: false }],
    suggestedCents: 10620,
  }),
});
export const SCENARIO_ORDER = ['fixed', 'tie', 'nofill'];

export const SEALED_RANGE = Object.freeze({ capMin: 10815, capMax: 10925, quoteMin: 10800, quoteMax: 10965, unfundedChance: 0.12 });

export function fnv1a(str) {
  let h = 0x811c9dc5;
  for (const ch of String(str)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}
export const hex = (n, len = 8) => n.toString(16).toUpperCase().padStart(len, '0').slice(-len);

export function cryptoRandom() {
  const a = new Uint32Array(1);
  globalThis.crypto.getRandomValues(a);
  return a[0] / 2 ** 32;
}
const randInt = (rng, min, max) => min + Math.floor(rng() * (max - min + 1));

export function drawSealedQuotes(rng = cryptoRandom) {
  const r = SEALED_RANGE;
  const capCents = randInt(rng, r.capMin, r.capMax);
  const rivals = [1, 2].map((slot) => ({
    slot,
    priceCents: randInt(rng, r.quoteMin, r.quoteMax),
    funded: rng() >= r.unfundedChance,
  }));
  return { capCents, rivals, nonce: hex(randInt(rng, 0, 0xffffffff)) };
}

/**
 * A practice round. In sealed mode the hidden numbers live only in this object,
 * which the UI never renders; use publicLots() for anything shown on screen.
 */
export function createRound({ mode, scenarioId = 'fixed', number, rng = cryptoRandom }) {
  if (mode !== 'public' && mode !== 'sealed') throw new TypeError(`Unknown mode: ${mode}`);
  if (!Number.isInteger(number) || number < 1) throw new TypeError('Round number must be a positive integer');
  let capCents;
  let rivals;
  let seed;
  let fixture = null;
  if (mode === 'public') {
    const sc = SCENARIOS[scenarioId];
    if (!sc) throw new TypeError(`Unknown scenario: ${scenarioId}`);
    capCents = sc.capCents;
    rivals = sc.rivals.map((r) => ({ ...r }));
    seed = `public|${sc.id}|${number}`;
    fixture = Object.freeze({ id: sc.id, label: sc.label, signature: hex(fnv1a(JSON.stringify([sc.id, sc.capCents, sc.rivals]))) });
  } else {
    const d = drawSealedQuotes(rng);
    capCents = d.capCents;
    rivals = d.rivals;
    seed = `sealed|${number}|${d.nonce}`;
  }
  const lots = [1, 2, 3].map((slot) =>
    Object.freeze({ slot, dealer: DEALERS[slot], serial: `BF\u00B7${pad(number)}\u00B7${pad(slot, 2)}\u00B7${hex(fnv1a(`${seed}|${slot}`), 4)}` }),
  );
  return Object.freeze({
    id: `BF-${mode === 'sealed' ? 'S' : 'P'}-${pad(number)}-${hex(fnv1a(seed), 4)}`,
    number,
    mode,
    scenarioId: mode === 'public' ? scenarioId : null,
    capCents,
    rivals: Object.freeze(rivals.map((r) => Object.freeze(r))),
    lots: Object.freeze(lots),
    fixture,
    fictional: true,
  });
}

/** What the board may render. Sealed lots carry no price or funding data at all. */
export function publicLots(round) {
  return round.lots.map((lot) => {
    if (lot.slot === YOUR_SLOT) return { ...lot, visible: false };
    if (round.mode === 'sealed') return { ...lot, visible: false };
    const r = round.rivals.find((x) => x.slot === lot.slot);
    return { ...lot, visible: true, priceCents: r.priceCents, funded: r.funded };
  });
}

/**
 * Lowest positive funded quote at or under the cap (inclusive) wins.
 * Equal prices go to the earlier slot. No eligible quote means no fill.
 */
export function resolveMatch({ quotes, capCents }) {
  if (!Number.isInteger(capCents) || capCents <= 0) throw new TypeError('Cap must be positive integer cents');
  const checked = quotes.map((q) => {
    let reason = null;
    if (!q.funded) reason = 'unfunded';
    else if (!Number.isInteger(q.priceCents) || q.priceCents <= 0) reason = 'non-positive';
    else if (q.priceCents > capCents) reason = 'above-cap';
    return { ...q, eligible: !reason, reason };
  });
  const winner = checked.filter((q) => q.eligible).sort((a, b) => a.priceCents - b.priceCents || a.slot - b.slot)[0] ?? null;
  const outcomes = checked
    .map((q) => {
      if (!q.eligible) return { slot: q.slot, won: false, reason: q.reason };
      if (q.slot === winner.slot) return { slot: q.slot, won: true, reason: 'winner' };
      return { slot: q.slot, won: false, reason: q.priceCents === winner.priceCents ? 'tie-later-slot' : 'outbid' };
    })
    .sort((a, b) => a.slot - b.slot);
  return Object.freeze({ filled: Boolean(winner), winnerSlot: winner?.slot ?? null, clearingCents: winner?.priceCents ?? null, outcomes });
}

/** Every escrow movement for one round. Requester escrows the cap; funded dealers escrow 100.00 EURC. */
export function computeSettlement({ quotes, capCents, match }) {
  const paid = match.filled ? match.clearingCents : 0;
  const requester = { escrowUsd: capCents, paidUsd: paid, refundUsd: capCents - paid, receivedMeur: match.filled ? NOTIONAL_CENTS : 0 };
  const dealers = {};
  for (const q of quotes) {
    const escrowMeur = q.funded ? NOTIONAL_CENTS : 0;
    const won = match.winnerSlot === q.slot;
    dealers[q.slot] = { escrowMeur, deliveredMeur: won ? NOTIONAL_CENTS : 0, receivedUsd: won ? paid : 0, refundMeur: won ? 0 : escrowMeur };
  }
  return { requester, dealers };
}

/** Practice-only test balances for your desk. Each order id settles exactly once. */
export function createLedger(initial = DEFAULT_BALANCE) {
  let meur = initial.meurCents;
  let tusd = initial.tusdCents;
  const settled = new Map();
  return {
    balances: () => ({ meurCents: meur, tusdCents: tusd }),
    hasSettled: (id) => settled.has(id),
    settledCount: () => settled.size,
    settle(round, yourPriceCents, now = Date.now()) {
      const prior = settled.get(round.id);
      if (prior) return { receipt: prior, replayed: true, priceChanged: prior.yourPriceCents !== yourPriceCents };
      if (!Number.isInteger(yourPriceCents) || yourPriceCents <= 0) throw new RangeError('Quote must be positive integer cents');
      const before = { meurCents: meur, tusdCents: tusd };
      const funded = meur >= NOTIONAL_CENTS;
      const quotes = [
        ...round.rivals.map((r) => ({ slot: r.slot, priceCents: r.priceCents, funded: r.funded })),
        { slot: YOUR_SLOT, priceCents: yourPriceCents, funded },
      ];
      const match = resolveMatch({ quotes, capCents: round.capCents });
      const settlement = computeSettlement({ quotes, capCents: round.capCents, match });
      const mine = settlement.dealers[YOUR_SLOT];
      meur = meur - mine.deliveredMeur;
      tusd = tusd + mine.receivedUsd;
      const receipt = Object.freeze({
        orderId: round.id,
        roundNumber: round.number,
        mode: round.mode,
        yourPriceCents,
        funded,
        youWon: match.winnerSlot === YOUR_SLOT,
        match,
        mine: Object.freeze(mine),
        requester: Object.freeze(settlement.requester),
        before: Object.freeze(before),
        after: Object.freeze({ meurCents: meur, tusdCents: tusd }),
        settledAt: now,
      });
      settled.set(round.id, receipt);
      return { receipt, replayed: false, priceChanged: false };
    },
    reset() {
      meur = initial.meurCents;
      tusd = initial.tusdCents;
    },
  };
}

function assertPublic(round) {
  if (round.mode !== 'public') throw new Error('Rival quotes are sealed in this round');
}

export function bestFundedRival(round) {
  assertPublic(round);
  return [...round.rivals].filter((r) => r.funded && r.priceCents > 0).sort((a, b) => a.priceCents - b.priceCents || a.slot - b.slot)[0] ?? null;
}

export function projectOutcome(round, priceCents, funded) {
  assertPublic(round);
  return resolveMatch({
    quotes: [...round.rivals, { slot: YOUR_SLOT, priceCents, funded }],
    capCents: round.capCents,
  });
}

const slotName = (slot) => `Slot ${pad(slot, 2)}`;

/** Lowest rival quote that would count: funded, positive and at or under the cap. */
export function bestEligibleRival(round) {
  assertPublic(round);
  return [...round.rivals]
    .filter((r) => r.funded && r.priceCents > 0 && r.priceCents <= round.capCents)
    .sort((a, b) => a.priceCents - b.priceCents || a.slot - b.slot)[0] ?? null;
}

/**
 * Your quote's projected fate, phrased from projectOutcome so that facts, hints
 * and statuses can never disagree with the actual match.
 */
export function projectQuote(round, priceCents, funded) {
  const match = projectOutcome(round, priceCents, funded);
  const mine = match.outcomes.find((o) => o.slot === YOUR_SLOT);
  const wins = match.winnerSlot === YOUR_SLOT;
  const note = {
    winner: 'leading',
    'tie-later-slot': `tie, ${slotName(match.winnerSlot).toLowerCase()} wins`,
    outbid: `behind, ${slotName(match.winnerSlot).toLowerCase()} wins`,
    'above-cap': 'over cap, cannot count',
    unfunded: 'unfunded, cannot count',
  }[mine.reason] ?? 'invalid price, cannot count';
  const result = wins
    ? `You fill at ${formatUsd(match.clearingCents)}`
    : match.filled ? `${slotName(match.winnerSlot)} fills at ${formatUsd(match.clearingCents)}` : 'No fill';
  return { match, mine, wins, note, result };
}

/** Fact row [label, value, tone] comparing your quote with the best rival that can actually win. */
export function rivalComparison(round, priceCents, funded) {
  const best = bestEligibleRival(round);
  const p = projectQuote(round, priceCents, funded);
  const lead = best ? `${formatUsd(priceCents - best.priceCents, { sign: true })} vs ${slotName(best.slot).toLowerCase()}` : 'No eligible rival';
  return ['vs best eligible rival', `${lead} \u00B7 ${p.note}`, p.wins ? 'good' : 'bad'];
}

/** Fact row shown before a valid price is entered. */
export function bestRivalFact(round) {
  const best = bestEligibleRival(round);
  if (best) return ['Best eligible rival', `${formatUsd(best.priceCents)} \u00B7 slot ${pad(best.slot, 2)}`];
  const funded = bestFundedRival(round);
  return ['Best eligible rival', funded ? `None \u00B7 slot ${pad(funded.slot, 2)} is over cap` : 'None funded'];
}

/** Status line after Match or Undercut sets your price. */
export function quoteActionStatus(round, kind, priceCents, funded) {
  const p = projectQuote(round, priceCents, funded);
  const m = p.match;
  const prefix = kind === 'match' ? `Matched ${formatUsd(priceCents)}.` : `Undercut to ${formatUsd(priceCents)}.`;
  const tail = m.filled ? `${slotName(m.winnerSlot)} would fill at ${formatUsd(m.clearingCents)}.` : 'Nothing would fill.';
  switch (p.mine.reason) {
    case 'winner':
      return `${prefix} Lowest eligible quote, so you would fill at ${formatUsd(priceCents)}.${kind === 'undercut' ? ' In a public market, the last dealer always gets this option.' : ''}`;
    case 'tie-later-slot':
      return `${prefix} A tie goes to the earlier slot, so ${slotName(m.winnerSlot)} would fill.`;
    case 'outbid':
      return `${prefix} ${slotName(m.winnerSlot)} is lower and would fill at ${formatUsd(m.clearingCents)}.`;
    case 'above-cap':
      return `${prefix} That is ${formatUsd(priceCents - round.capCents)} over the ${formatUsd(round.capCents)} cap, so it cannot count. ${tail}`;
    case 'unfunded':
      return `${prefix} Your desk has less than 100.00 EURC to escrow, so this quote cannot count. ${tail}`;
    default:
      return `${prefix} Invalid price, so it cannot count. ${tail}`;
  }
}

/** Accessible labels for the Match and Undercut buttons, including what each would lead to. */
export function rivalActionHints(round, funded) {
  const best = bestFundedRival(round);
  if (!best) return null;
  const matchNote = projectQuote(round, best.priceCents, funded).note;
  const under = best.priceCents - 1;
  const underNote = under > 0 ? projectQuote(round, under, funded).note : 'invalid price';
  return {
    match: `Match the best funded rival at ${formatUsd(best.priceCents)} (${matchNote})`,
    undercut: `Undercut the best funded rival by one cent, to ${formatUsd(under)} (${underNote})`,
  };
}
/** Caption for one lot after the reveal. Sealed rivals never expose a price or a reason. */
export function lotOutcome(round, receipt, slot) {
  const m = receipt.match;
  const o = m.outcomes.find((x) => x.slot === slot);
  const price = slot === YOUR_SLOT ? receipt.yourPriceCents : round.rivals.find((r) => r.slot === slot)?.priceCents;
  if (round.mode === 'public') {
    switch (o.reason) {
      case 'winner': return { won: true, label: `Filled at ${formatUsd(price)}` };
      case 'outbid': return { won: false, label: `Outbid by ${formatUsd(price - m.clearingCents)}` };
      case 'tie-later-slot': return { won: false, label: `Tied at ${formatUsd(price)}, later slot` };
      case 'above-cap': return { won: false, label: `Over cap by ${formatUsd(price - round.capCents)}` };
      case 'unfunded': return { won: false, label: 'Unfunded, cannot count' };
      default: return { won: false, label: 'Invalid price' };
    }
  }
  if (slot === YOUR_SLOT) {
    if (o.won) return { won: true, label: `Filled at ${formatUsd(price)}` };
    if (o.reason === 'unfunded') return { won: false, label: 'Not filled: you were unfunded' };
    return { won: false, label: m.filled ? 'Not filled' : 'No fill, escrow refunded' };
  }
  if (o.won) return { won: true, label: 'Filled. Price stays private' };
  return { won: false, label: m.filled ? 'Not filled. Stays sealed' : 'No fill. Stays sealed' };
}

export function resultSummary(round, receipt) {
  const m = receipt.match;
  const pub = round.mode === 'public';
  const mine = m.outcomes.find((o) => o.slot === YOUR_SLOT);
  const p = receipt.yourPriceCents;
  if (receipt.youWon) {
    return {
      title: `Filled. Your ${formatUsd(p)} took the order.`,
      detail: pub
        ? `Lowest funded quote at or under the ${formatUsd(round.capCents)} cap. You delivered 100.00 EURC and received ${formatUsd(p)} USDC.`
        : `Yours was the lowest funded quote at or under the hidden cap. Rival prices, their funding and the cap stay private. You delivered 100.00 EURC and received ${formatUsd(p)} USDC.`,
    };
  }
  if (!m.filled) {
    return {
      title: 'No fill. Every escrow is refunded.',
      detail: mine.reason === 'unfunded'
        ? 'Your desk had less than 100.00 EURC to escrow, so your quote could not count, and no other quote qualified.'
        : pub
          ? `No funded quote was at or under the ${formatUsd(round.capCents)} cap.`
          : 'No funded quote cleared the hidden cap. Nobody learns by how much.',
    };
  }
  const w = slotName(m.winnerSlot);
  if (!pub) {
    return {
      title: `${w} filled. Your quote did not.`,
      detail: mine.reason === 'unfunded'
        ? 'Your desk had less than 100.00 EURC to escrow, so your quote could not count.'
        : 'Sealed mode publishes only the winning slot. The winning price, the cap and the other losing quote stay private.',
    };
  }
  const detail = {
    outbid: `You were ${formatUsd(p - m.clearingCents)} too high.`,
    'tie-later-slot': `You tied at ${formatUsd(p)}. Ties go to the earlier slot, so one cent lower would have won.`,
    'above-cap': `Your quote was ${formatUsd(p - round.capCents)} over the ${formatUsd(round.capCents)} cap.`,
    unfunded: 'Your desk had less than 100.00 EURC to escrow, so your quote could not count.',
  }[mine.reason] ?? '';
  return { title: `${w} filled at ${formatUsd(m.clearingCents)}.`, detail };
}

const timeFmt = (ms) => {
  try {
    return new Date(ms).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return new Date(ms).toISOString();
  }
};

/** Receipt rows: [label, value, tone?]. Sealed receipts carry only your own numbers and the public winner slot. */
export function receiptLines(round, receipt) {
  const m = receipt.match;
  const pub = round.mode === 'public';
  const mine = m.outcomes.find((o) => o.slot === YOUR_SLOT);
  let outcome;
  if (receipt.youWon) outcome = 'FILLED \u00B7 Slot 03';
  else if (mine.reason === 'unfunded') outcome = 'NOT FUNDED \u00B7 ineligible';
  else if (m.filled) outcome = `NOT FILLED \u00B7 ${slotName(m.winnerSlot)} won`;
  else outcome = 'NO FILL \u00B7 all refunded';
  const lines = [
    ['Order', receipt.orderId],
    ['Market', pub ? 'Public' : 'Sealed'],
    ['Source', pub ? `Fixture \u201C${round.fixture.label}\u201D \u00B7 sig ${round.fixture.signature}` : 'Fresh hidden draw'],
    ['Your quote', `${formatUsd(receipt.yourPriceCents)} USDC`],
    ['Notional', formatMeur(NOTIONAL_CENTS)],
    ['Implied rate', `${formatRate(receipt.yourPriceCents)} USDC/EURC`],
    ['Outcome', outcome, receipt.youWon ? 'win' : 'em'],
  ];
  if (pub) {
    if (m.filled && !receipt.youWon) lines.push(['Fill price', `${formatUsd(m.clearingCents)} \u00B7 ${slotName(m.winnerSlot)}`]);
    lines.push(['Cap', formatUsd(round.capCents)]);
  }
  lines.push(
    ['Escrowed', formatMeur(receipt.mine.escrowMeur)],
    ['Delivered', formatMeur(receipt.mine.deliveredMeur)],
    ['Received', `${formatUsd(receipt.mine.receivedUsd)} USDC`],
    ['Refunded', formatMeur(receipt.mine.refundMeur)],
    ['Balance after', `${formatMeur(receipt.after.meurCents)} \u00B7 ${formatUsd(receipt.after.tusdCents)} USDC`],
    ['Settled', `${timeFmt(receipt.settledAt)} local`],
  );
  return lines;
}

export const ROLES = Object.freeze([
  { id: 'you', label: 'You', sub: 'Slot 03 dealer', long: 'you, the Slot 03 dealer,' },
  { id: 'rival', label: 'Rival', sub: 'Slot 01 \u00B7 Aldine', long: 'Aldine, the Slot 01 dealer,' },
  { id: 'requester', label: 'Requester', sub: 'Buys the lot', long: 'the requester' },
  { id: 'public', label: 'Public', sub: 'Any observer', long: 'any public observer' },
]);

/**
 * Who can read what, as rows of { field, access, value, note }.
 * access: visible (value shown) | redacted (that role can read it; you cannot) | hidden (hidden in this simulation; encrypted onchain) | pending.
 * Only values you are entitled to are ever placed in `value`.
 */
export function viewFor(round, receipt, role) {
  const pub = round.mode === 'public';
  const m = receipt?.match ?? null;
  const rows = [{ field: 'Request', access: 'visible', value: '100.00 EURC for USDC', note: '' }];
  for (const slot of [1, 2, 3]) {
    const field = slot === YOUR_SLOT ? 'Slot 03 quote (yours)' : `Slot ${pad(slot, 2)} quote`;
    if (pub) {
      const price = slot === YOUR_SLOT ? receipt?.yourPriceCents : round.rivals.find((r) => r.slot === slot).priceCents;
      rows.push(price == null ? { field, access: 'pending', value: null, note: 'Not submitted yet' } : { field, access: 'visible', value: formatUsd(price), note: 'Public quote' });
      continue;
    }
    const owner = slot === YOUR_SLOT ? 'you' : slot === 1 ? 'rival' : null;
    if (role === owner && slot === YOUR_SLOT) {
      rows.push({ field, access: 'visible', value: receipt ? formatUsd(receipt.yourPriceCents) : 'Not submitted', note: 'Your own quote. Onchain it is encrypted; only you can decrypt it.' });
    } else if (role === owner) {
      rows.push({ field, access: 'redacted', value: null, note: 'Aldine can decrypt its own quote. Not shown to you.' });
    } else {
      rows.push({ field, access: 'hidden', value: null, note: 'Hidden in this simulation. Onchain it is encrypted under Zama FHE; only its dealer can decrypt it.' });
    }
  }
  if (pub) rows.push({ field: 'Requester cap', access: 'visible', value: formatUsd(round.capCents), note: 'Public in this mode' });
  else if (role === 'requester') rows.push({ field: 'Requester cap', access: 'redacted', value: null, note: 'The requester can decrypt its own cap. Not shown to you.' });
  else rows.push({ field: 'Requester cap', access: 'hidden', value: null, note: 'Hidden in this simulation. Onchain the cap is encrypted under Zama FHE; only the requester can decrypt it.' });

  if (!m) rows.push({ field: 'Winning slot', access: 'pending', value: null, note: 'Published after the reveal' });
  else rows.push({ field: 'Winning slot', access: 'visible', value: m.filled ? slotName(m.winnerSlot) : 'None, no fill', note: pub ? '' : 'Public by design' });

  if (!m) rows.push({ field: 'Fill price', access: 'pending', value: null, note: 'Known after the reveal' });
  else if (!m.filled) rows.push({ field: 'Fill price', access: 'visible', value: 'None', note: 'No fill' });
  else if (pub) rows.push({ field: 'Fill price', access: 'visible', value: formatUsd(m.clearingCents), note: '' });
  else {
    const winnerRole = m.winnerSlot === YOUR_SLOT ? 'you' : m.winnerSlot === 1 ? 'rival' : 'slot2';
    const entitled = role === 'requester' || role === winnerRole;
    if (entitled && m.winnerSlot === YOUR_SLOT) rows.push({ field: 'Fill price', access: 'visible', value: formatUsd(m.clearingCents), note: 'Readable by the requester and you, the winner' });
    else if (entitled) rows.push({ field: 'Fill price', access: 'redacted', value: null, note: `Readable by the requester and ${slotName(m.winnerSlot)}. Not shown to you.` });
    else rows.push({ field: 'Fill price', access: 'hidden', value: null, note: 'Hidden in this simulation. Onchain the fill price is encrypted under Zama FHE; only the requester and the winning dealer can decrypt it.' });
  }

  if (!receipt) rows.push({ field: 'Payouts and refunds', access: 'pending', value: null, note: 'Settled after the reveal' });
  else if (pub) {
    rows.push({
      field: 'Payouts and refunds',
      access: 'visible',
      value: m.filled ? `${slotName(m.winnerSlot)} +${formatUsd(m.clearingCents)} \u00B7 requester refund ${formatUsd(round.capCents - m.clearingCents)}` : 'All escrow refunded',
      note: 'Every transfer is public',
    });
  } else if (role === 'you') {
    rows.push({ field: 'Payouts and refunds', access: 'visible', value: `You: +${formatUsd(receipt.mine.receivedUsd)} USDC \u00B7 refund ${formatMeur(receipt.mine.refundMeur)}`, note: 'Only your own transfers' });
  } else if (role === 'public') {
    rows.push({ field: 'Payouts and refunds', access: 'hidden', value: null, note: 'Hidden in this simulation. Onchain balances are encrypted under Zama FHE; observers see that transfers happened, not the amounts.' });
  } else {
    rows.push({ field: 'Payouts and refunds', access: 'redacted', value: null, note: 'Each party can decrypt its own transfers. Not shown to you.' });
  }
  return rows;
}

export function timelineFor(mode) {
  const pub = mode === 'public';
  return [
    { title: 'Request opens', pub: 'Pair, size of 100.00 EURC, three dealer slots, deadline', priv: pub ? 'Nothing. The cap is public too.' : 'The requester\u2019s cap, encrypted' },
    { title: 'Dealers fund and quote', pub: pub ? 'Every price and every escrow' : 'Which slots have quoted', priv: pub ? 'Nothing' : 'Prices and escrow amounts, encrypted' },
    { title: 'Window closes', pub: 'Close time. No more quotes', priv: pub ? 'Nothing' : 'Still every price' },
    { title: pub ? 'Matching in the open' : 'Encrypted comparison', pub: pub ? 'Anyone can recompute the winner' : 'That matching ran', priv: pub ? 'Nothing' : 'Every comparison. Practice simulates this step in your browser; onchain it runs under FHE.' },
    { title: 'Winning slot published', pub: 'The winning slot, or no fill', priv: pub ? 'Nothing' : 'The winning price, losing prices and the cap' },
    { title: 'Settle and refund', pub: pub ? 'Every transfer amount' : 'That transfers happened', priv: pub ? 'Nothing' : 'Payouts and refunds. Each party decrypts only its own' },
  ];
}
