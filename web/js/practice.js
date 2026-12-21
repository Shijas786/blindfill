import { $, $$, h, wait, reduceMotion } from './dom.js';
import { parsePrice, formatUsd, formatPlain, formatRate, formatMeur, amountInWords, MAX_CENTS, pad } from './money.js';
import {
  SCENARIOS, NOTIONAL_CENTS, YOUR_SLOT, ROLES, createRound, createLedger, bestFundedRival, projectOutcome,
  publicLots, lotOutcome, receiptLines, resultSummary, viewFor, timelineFor,
} from './auction.js';
import { sound } from './sound.js';
import { envelopeHTML, barcodeSVG } from './art.js';

const BUSY = new Set(['sealing', 'matching', 'replaying']);
const ACCESS_LABEL = { visible: 'Readable', redacted: 'Theirs only', hidden: 'Encrypted', pending: 'Not yet' };

export function initPractice() {
  const ledger = createLedger();
  const st = { mode: 'public', scenarioId: 'fixed', roundNo: 0, round: null, phase: 'quoting', receipt: null, role: 'you', replays: 0, touched: false };

  const el = {
    view: $('#view-practice'),
    modeInputs: $$('input[name="mode"]'),
    scenarioField: $('#scenario-control'),
    scenarioInputs: $$('input[name="scenario"]'),
    scenarioBlurb: $('#scenario-blurb'),
    sealedRound: $('#sealed-round'),
    redraw: $('#redraw'),
    modeNote: $('#mode-note'),
    stage: $('#stage'),
    roundId: $('#round-id'),
    rivalHosts: [$('#lot-1'), $('#lot-2')],
    youLot: $('#lot-3'),
    youCaption: $('#lot-3-caption'),
    ticket: $('#ticket'),
    serial: $('#ticket-serial'),
    price: $('#price'),
    words: $('#price-words'),
    rate: $('#price-rate'),
    error: $('#price-error'),
    steps: $$('[data-step]'),
    match: $('#match-best'),
    undercut: $('#undercut'),
    facts: $('#ticket-facts'),
    submit: $('#submit'),
    submitLabel: $('#submit-label'),
    submitPrice: $('#submit-price'),
    after: $('#ticket-after'),
    replay: $('#replay'),
    next: $('#new-round'),
    jump: $('#jump-receipt'),
    sealPrice: $('#seal-price'),
    sealOrder: $('#seal-order'),
    ticketStamp: $('#ticket-stamp'),
    status: $('#stage-status'),
    briefCap: $('#brief-cap'),
    briefData: $('#brief-data'),
    briefBalance: $('#brief-balance'),
    resetBalance: $('#reset-balance'),
    result: $('#result'),
    resultTitle: $('#result-title'),
    resultSub: $('#result-sub'),
    receiptLines: $('#receipt-lines'),
    receiptMode: $('#receipt-mode'),
    barcode: $('#receipt-barcode'),
    barcodeId: $('#receipt-order'),
    replayNote: $('#receipt-replay'),
    roleInputs: $$('input[name="role"]'),
    viewRows: $('#view-rows'),
    viewCaption: $('#view-caption'),
    timeline: $('#timeline'),
  };

  const setStatus = (t) => { el.status.textContent = t; };
  const parseCurrent = () => parsePrice(el.price.value);

  function setPhase(phase) {
    st.phase = phase;
    el.view.dataset.phase = phase;
    const busy = BUSY.has(phase);
    const quoting = phase === 'quoting';
    const done = phase === 'settled' || phase === 'replaying';
    for (const i of [...el.modeInputs, ...el.scenarioInputs]) i.disabled = busy;
    el.redraw.disabled = busy;
    el.price.readOnly = !quoting;
    for (const b of el.steps) b.disabled = !quoting;
    if (!quoting) el.match.disabled = el.undercut.disabled = true;
    el.submit.hidden = done;
    el.submit.disabled = !quoting;
    el.after.hidden = !done;
    el.replay.disabled = busy;
    el.next.disabled = busy;
    el.jump.disabled = busy;
    el.resetBalance.disabled = busy;
    if (quoting) el.submitLabel.textContent = st.mode === 'sealed' ? 'Seal & submit' : 'Submit public quote';
  }

  function renderModeUI() {
    el.view.dataset.mode = st.mode;
    el.stage.dataset.mode = st.mode;
    for (const i of el.modeInputs) i.checked = i.value === st.mode;
    for (const i of el.scenarioInputs) i.checked = i.value === st.scenarioId;
    el.scenarioField.hidden = st.mode !== 'public';
    el.sealedRound.hidden = st.mode !== 'sealed';
    el.scenarioBlurb.textContent = SCENARIOS[st.scenarioId].blurb;
  }

  function renderLots() {
    const lots = publicLots(st.round);
    lots.filter((l) => l.slot !== YOUR_SLOT).forEach((lot, i) => {
      const host = el.rivalHosts[i];
      host.className = 'lot';
      host.dataset.slot = String(lot.slot);
      host.innerHTML = `${envelopeHTML(lot)}<p class="lot-caption" data-caption></p>`;
    });
    el.serial.textContent = lots[2].serial;
    el.roundId.textContent = st.round.id;
  }

  function renderBrief() {
    const r = st.round;
    el.briefCap.textContent = r.mode === 'public' ? formatUsd(r.capCents) : 'Sealed';
    el.briefCap.classList.toggle('is-sealed', r.mode === 'sealed');
    el.briefData.textContent = r.mode === 'public' ? `Fictional fixture \u00B7 sig ${r.fixture.signature}` : 'Fresh hidden draw \u00B7 fictional';
    const b = ledger.balances();
    el.briefBalance.textContent = `${formatMeur(b.meurCents)} \u00B7 ${formatUsd(b.tusdCents)} tUSD`;
    el.resetBalance.hidden = b.meurCents >= NOTIONAL_CENTS;
  }

  function renderFacts(parsed) {
    const rows = [];
    const bal = ledger.balances();
    const funded = bal.meurCents >= NOTIONAL_CENTS;
    if (st.mode === 'public') {
      const r = st.round;
      const best = bestFundedRival(r);
      if (best && parsed.ok) {
        const d = parsed.cents - best.priceCents;
        const note = d < 0 ? 'leading' : d > 0 ? 'behind' : `tie, slot ${pad(best.slot, 2)} wins`;
        rows.push(['vs best rival', `${formatUsd(d, { sign: true })} \u00B7 ${note}`, d < 0 ? 'good' : 'bad']);
      } else {
        rows.push(['Best rival', best ? `${formatUsd(best.priceCents)} \u00B7 slot ${pad(best.slot, 2)}` : 'None funded']);
      }
      if (parsed.ok) {
        const head = r.capCents - parsed.cents;
        rows.push(['Cap headroom', `${formatUsd(head, { sign: true })}${head < 0 ? ' \u00B7 over cap' : ''}`, head < 0 ? 'bad' : '']);
        const m = projectOutcome(r, parsed.cents, funded);
        const text = m.winnerSlot === YOUR_SLOT ? `You fill at ${formatUsd(m.clearingCents)}` : m.filled ? `Slot ${pad(m.winnerSlot, 2)} fills` : 'No fill';
        rows.push(['If sent now', text, m.winnerSlot === YOUR_SLOT ? 'good' : '']);
      } else {
        rows.push(['Requester cap', formatUsd(r.capCents)]);
      }
    } else {
      rows.push(['Rival quotes', '2 sealed, unseen']);
      rows.push(['Requester cap', 'Sealed']);
      rows.push(['If sent now', 'Unknown until reveal']);
    }
    rows.push(['Your escrow', funded ? `100.00 of ${formatPlain(bal.meurCents)} mEUR` : `Unfunded \u00B7 ${formatPlain(bal.meurCents)} mEUR`, funded ? '' : 'bad']);
    el.facts.replaceChildren(...rows.map(([k, v, tone]) => h('div', { class: tone ? `fact is-${tone}` : 'fact' }, h('dt', { text: k }), h('dd', { text: v }))));
  }

  function updateTicket() {
    const parsed = parseCurrent();
    const raw = el.price.value.trim();
    const showErr = !parsed.ok && (raw !== '' || st.touched);
    el.error.textContent = showErr ? parsed.error : '';
    el.price.setAttribute('aria-invalid', showErr ? 'true' : 'false');
    el.ticket.classList.toggle('has-error', showErr);
    el.words.textContent = parsed.ok ? amountInWords(parsed.cents) : 'Dollars and cents, up to $999.99';
    el.rate.textContent = parsed.ok ? formatRate(parsed.cents) : '\u2014';
    el.submitPrice.textContent = parsed.ok ? formatUsd(parsed.cents) : '';
    renderFacts(parsed);
    const pub = st.mode === 'public';
    el.match.hidden = !pub;
    el.undercut.hidden = !pub;
    if (pub) {
      const best = bestFundedRival(st.round);
      const quoting = st.phase === 'quoting';
      if (best) {
        el.match.textContent = `Match ${formatUsd(best.priceCents)}`;
        el.match.setAttribute('aria-label', `Match the best funded rival at ${formatUsd(best.priceCents)}`);
        el.undercut.textContent = `Undercut 1\u00A2 \u2192 ${formatUsd(best.priceCents - 1)}`;
        el.undercut.setAttribute('aria-label', `Undercut the best funded rival by one cent, to ${formatUsd(best.priceCents - 1)}`);
        el.match.disabled = !quoting;
        el.undercut.disabled = !quoting || best.priceCents <= 1;
      } else {
        el.match.textContent = 'No funded rival';
        el.match.disabled = el.undercut.disabled = true;
      }
    }
  }

  function setPrice(cents) {
    el.price.value = formatPlain(Math.min(MAX_CENTS, Math.max(1, cents)));
    updateTicket();
  }

  function adjust(delta) {
    if (st.phase !== 'quoting') return;
    const p = parseCurrent();
    const base = p.ok ? p.cents : SCENARIOS[st.scenarioId].suggestedCents;
    setPrice(base + delta);
    sound.play('tick');
  }

  function clearOutcome() {
    for (const host of [...el.rivalHosts, el.youLot]) {
      host.classList.remove('is-winner', 'is-unfilled');
      const cap = host.querySelector('[data-caption]');
      if (cap) cap.textContent = '';
    }
    el.stage.removeAttribute('data-outcome');
    if (el.youLot.classList.contains('is-submitted')) el.ticketStamp.textContent = 'Submitted';
  }

  function resetTicket() {
    el.youLot.classList.remove('is-sealed', 'is-submitted', 'is-winner', 'is-unfilled');
    el.youCaption.textContent = '';
    el.ticketStamp.textContent = '';
    el.sealPrice.textContent = '';
    el.sealOrder.textContent = '';
    clearOutcome();
  }

  function startRound({ notice = '', price } = {}) {
    st.roundNo += 1;
    st.round = createRound({ mode: st.mode, scenarioId: st.scenarioId, number: st.roundNo });
    st.receipt = null;
    st.replays = 0;
    st.touched = false;
    renderModeUI();
    renderLots();
    resetTicket();
    if (price != null) el.price.value = formatPlain(price);
    el.modeNote.textContent = notice;
    el.result.hidden = true;
    setPhase('quoting');
    renderBrief();
    updateTicket();
    setStatus(`Round ${pad(st.round.number)}: two ${st.mode === 'sealed' ? 'sealed' : 'public'} quotes are in. Yours is the last slot.`);
  }

  function applyOutcome(receipt) {
    const r = st.round;
    for (const host of el.rivalHosts) {
      const slot = Number(host.dataset.slot);
      const out = lotOutcome(r, receipt, slot);
      host.classList.toggle('is-winner', out.won);
      host.classList.toggle('is-unfilled', !out.won);
      host.querySelector('[data-caption]').textContent = out.label;
      const envEl = host.querySelector('.env');
      envEl.setAttribute('aria-label', `${envEl.dataset.label}. ${out.label}.`);
    }
    const you = lotOutcome(r, receipt, YOUR_SLOT);
    el.youLot.classList.toggle('is-winner', you.won);
    el.youLot.classList.toggle('is-unfilled', !you.won);
    el.youCaption.textContent = you.label;
    el.ticketStamp.textContent = you.won ? 'Filled' : r.mode === 'public' ? 'Not filled' : '';
    el.stage.dataset.outcome = receipt.match.filled ? 'filled' : 'nofill';
  }

  async function runReveal(receipt, isReplay) {
    clearOutcome();
    setPhase(isReplay ? 'replaying' : 'matching');
    el.stage.classList.remove('is-matching');
    void el.stage.offsetWidth;
    el.stage.classList.add('is-matching');
    sound.play('scan');
    setStatus(st.round.mode === 'sealed' ? 'Comparing three sealed quotes. Simulated in this tab, not FHE.' : 'Matching three public quotes.');
    await wait(1150);
    el.stage.classList.remove('is-matching');
    applyOutcome(receipt);
    sound.play(receipt.youWon ? 'fill' : receipt.match.filled ? 'reveal' : 'nofill');
    await wait(380);
  }

  async function submit() {
    if (BUSY.has(st.phase)) return;
    if (st.phase === 'settled') { await replay(); return; }
    st.touched = true;
    const parsed = parseCurrent();
    if (!parsed.ok) {
      updateTicket();
      sound.play('error');
      el.price.focus();
      setStatus(parsed.error);
      return;
    }
    const round = st.round;
    const sealed = round.mode === 'sealed';
    const price = parsed.cents;
    el.price.value = formatPlain(price);
    setPhase('sealing');
    el.submitLabel.textContent = sealed ? 'Sealing\u2026' : 'Submitting\u2026';
    el.sealPrice.textContent = formatUsd(price);
    el.sealOrder.textContent = round.id;
    el.ticketStamp.textContent = sealed ? '' : 'Submitted';
    el.youLot.classList.add(sealed ? 'is-sealed' : 'is-submitted');
    sound.play(sealed ? 'seal' : 'press');
    setStatus(sealed
      ? 'Sealing your quote. In practice the number stays in this tab; nothing is encrypted.'
      : 'Your quote is public. Both rivals can read it.');
    await wait(sealed ? 950 : 520);
    const { receipt } = ledger.settle(round, price);
    st.receipt = receipt;
    await runReveal(receipt, false);
    renderBrief();
    renderResult(receipt);
    setPhase('settled');
    setStatus(`${resultSummary(round, receipt).title} The receipt is below.`);
  }

  async function replay() {
    if (st.phase !== 'settled' || !st.receipt) return;
    const attempt = ledger.settle(st.round, st.receipt.yourPriceCents);
    if (!attempt.replayed) throw new Error('Ledger settled the same order twice');
    st.replays += 1;
    const b = ledger.balances();
    await runReveal(st.receipt, true);
    setPhase('settled');
    renderReplayNote();
    setStatus(`Replay only. Order ${st.receipt.orderId} settled once and nothing was spent twice. Balance unchanged: ${formatMeur(b.meurCents)} \u00B7 ${formatUsd(b.tusdCents)} tUSD.`);
  }

  function renderReplayNote() {
    el.replayNote.textContent = st.replays
      ? `Settled once \u00B7 replayed ${st.replays}\u00D7 \u00B7 no extra spend`
      : 'Settles once \u00B7 a replay never spends again';
  }

  function valueCell(row) {
    let v;
    if (row.access === 'visible') v = h('span', { class: 'v-val', text: row.value });
    else if (row.access === 'redacted') v = h('span', { class: 'redact', role: 'img', 'aria-label': 'Redacted for you' }, '000.00');
    else if (row.access === 'hidden') v = h('span', { class: 'cipher', role: 'img', 'aria-label': 'Encrypted' }, '0x\u2022\u2022\u2022\u2022');
    else v = h('span', { class: 'v-pending', text: '\u2014' });
    return h('div', { class: 'v-cell' }, v, row.note ? h('small', { text: row.note }) : null);
  }

  function renderViews() {
    if (!st.receipt) return;
    const role = ROLES.find((x) => x.id === st.role);
    el.viewCaption.textContent = `What ${role.long} can read in this ${st.round.mode} round`;
    el.viewRows.replaceChildren(...viewFor(st.round, st.receipt, st.role).map((row) => h('tr', {},
      h('th', { scope: 'row', text: row.field }),
      h('td', {}, h('span', { class: `access access-${row.access}`, text: ACCESS_LABEL[row.access] })),
      h('td', {}, valueCell(row)),
    )));
  }

  function renderTimeline() {
    el.timeline.replaceChildren(...timelineFor(st.round.mode).map((s, i) => h('li', {},
      h('span', { class: 't-n', text: pad(i + 1, 2) }),
      h('div', {},
        h('p', { class: 't-title', text: s.title }),
        h('div', { class: 't-cols' },
          h('p', {}, h('b', { text: 'Public' }), s.pub),
          h('p', {}, h('b', { text: 'Private' }), s.priv)),
      ),
    )));
  }

  function renderResult(receipt) {
    const r = st.round;
    const sum = resultSummary(r, receipt);
    el.resultTitle.textContent = sum.title;
    el.resultSub.textContent = sum.detail;
    el.receiptMode.textContent = r.mode === 'public' ? 'Public market' : 'Sealed market';
    el.receiptLines.replaceChildren(...receiptLines(r, receipt).map(([k, v, tone]) => h('div', { class: tone ? `rl is-${tone}` : 'rl' },
      h('dt', { text: k }), h('dd', { text: v }))));
    el.barcode.innerHTML = barcodeSVG(receipt.orderId);
    el.barcodeId.textContent = receipt.orderId;
    el.result.dataset.outcome = receipt.youWon ? 'won' : receipt.match.filled ? 'lost' : 'nofill';
    renderReplayNote();
    renderViews();
    renderTimeline();
    el.result.hidden = false;
  }

  function switchMode(mode) {
    if (mode === st.mode || BUSY.has(st.phase)) return;
    st.mode = mode;
    sound.play('toggle');
    const n = pad(st.roundNo + 1);
    if (mode === 'sealed') {
      startRound({ notice: `Fresh sealed round ${n}. Both rivals re-quoted privately and the cap is now hidden. Prices you saw in Public do not carry over.` });
    } else {
      startRound({ price: SCENARIOS[st.scenarioId].suggestedCents, notice: `Public round ${n}. Every quote and the cap are visible to everyone.` });
    }
  }

  // Events
  el.ticket.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  el.price.addEventListener('input', (e) => {
    if (e.inputType?.startsWith('insert')) sound.play('tick');
    updateTicket();
  });
  el.price.addEventListener('blur', () => {
    const p = parseCurrent();
    if (p.ok && st.phase === 'quoting') el.price.value = formatPlain(p.cents);
    updateTicket();
  });
  el.price.addEventListener('keydown', (e) => {
    if (st.phase !== 'quoting') return;
    const map = { ArrowUp: e.shiftKey ? 10 : 1, ArrowDown: e.shiftKey ? -10 : -1, PageUp: 100, PageDown: -100 };
    if (map[e.key]) { e.preventDefault(); adjust(map[e.key]); }
  });
  for (const b of el.steps) b.addEventListener('click', () => adjust(Number(b.dataset.step)));
  el.match.addEventListener('click', () => {
    const best = bestFundedRival(st.round);
    if (!best) return;
    setPrice(best.priceCents);
    sound.play('step');
    setStatus(`Matched ${formatUsd(best.priceCents)}. A tie goes to the earlier slot.`);
  });
  el.undercut.addEventListener('click', () => {
    const best = bestFundedRival(st.round);
    if (!best) return;
    setPrice(best.priceCents - 1);
    sound.play('step');
    setStatus(`Undercut to ${formatUsd(best.priceCents - 1)}. In a public market, the last dealer always gets this option.`);
  });
  for (const i of el.modeInputs) i.addEventListener('change', () => { if (i.checked) switchMode(i.value); });
  for (const i of el.scenarioInputs) {
    i.addEventListener('change', () => {
      if (!i.checked || BUSY.has(st.phase)) return;
      st.scenarioId = i.value;
      sound.play('toggle');
      startRound({ price: SCENARIOS[i.value].suggestedCents });
    });
  }
  el.redraw.addEventListener('click', () => {
    sound.play('toggle');
    startRound({ notice: `Fresh sealed round ${pad(st.roundNo + 1)}. New hidden quotes and a new hidden cap.` });
  });
  el.next.addEventListener('click', () => {
    sound.play('toggle');
    if (st.mode === 'sealed') startRound({ notice: `Fresh sealed round ${pad(st.roundNo + 1)}. New hidden quotes and a new hidden cap.` });
    else startRound({ price: SCENARIOS[st.scenarioId].suggestedCents });
    el.price.focus();
  });
  el.replay.addEventListener('click', () => replay());
  el.jump.addEventListener('click', () => {
    el.result.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
    el.resultTitle.focus({ preventScroll: true });
  });
  for (const i of el.roleInputs) {
    i.addEventListener('change', () => {
      if (!i.checked) return;
      st.role = i.value;
      sound.play('tick');
      renderViews();
    });
  }
  el.resetBalance.addEventListener('click', () => {
    ledger.reset();
    sound.play('toggle');
    renderBrief();
    updateTicket();
    setStatus('Practice balance reset to 300.00 mEUR. Orders already settled stay settled.');
  });

  startRound({ price: SCENARIOS.fixed.suggestedCents });
}
