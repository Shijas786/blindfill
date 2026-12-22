import evidence from '../evidence.json' with { type: 'json' };
import { icon, hashBars, stamp } from './art.js';
import { $, $$, h, reduceMotion } from './dom.js';
import { createReplay } from './replay.js';
import { fallbackMessage, runLive } from './demo-api.js';
import { FLOWS, STEPS, TOTAL_STEPS, initialState, recordsToEvents, reduce, visible } from './demo-state.js';
import { explorerAddressUrl } from './evidence.js';
import { addrLink, txLink } from './links.js';
import { formatShare, formatUsd } from './money.js';

const CASES = {
  honest: ['Honest invoice', 'Both copies match.'],
  inflated: ['Inflated amount', 'The supplier asks for more than the customer owes.'],
  repledged: ['Same invoice again', 'Sent to three other lenders while still pledged.'],
};
const STEP_TEXT = {
  submit: ['Supplier asks', 'Sends the encrypted invoice'],
  confirm: ['Customer confirms', 'Copies compared while encrypted'],
  decide: ['Yes or no', 'Refusal reasons stay private'],
  close: ['Lenders bid', 'Three sealed fees, fully backed'],
  settle: ['Supplier is paid', 'Losing lenders get refunds'],
  repay: ['Customer repays', 'Full amount to the lender'],
  release: ['Pledge released', 'Repayment is proven'],
};
const VERDICT = { accepted: 'Accepted', funded: 'Funded', repaid: 'Funded and repaid', refused: 'Refused' };
const REPLAY_RESULT = {
  submit: 'The supplier sent an encrypted invoice.',
  confirm: 'The customer sent its own encrypted copy.',
  close: 'Three lenders locked funds and submitted sealed fees.',
  settle: 'Supplier paid. The other lenders got their funds back.',
  repay: 'The customer repaid the winning lender.',
  release: 'Repayment verified. The pledge was released.',
};
const ROLE = {
  supplier: ['Supplier', 'The supplier reads its own request, and the fee and cash once it is paid.'],
  customer: ['Customer', 'The customer reads its own copy and the reason for a refusal. It can’t see the lender’s fee.'],
  lender: ['Winning lender', 'Invited lenders can read the amount only after the invoice is accepted. The winner also sees its fee and the cash paid out.'],
  auditor: ['Auditor, if granted', 'Only if the supplier grants access to a funded invoice. This column shows what that grant would open.'],
};
const REASON = { 1: 'Doesn’t match the customer’s copy', 2: 'Already pledged' };
const PRIVATE_ROWS = [
  ['number', 'Invoice number', (v) => v],
  ['claimed', 'Amount requested', formatUsd],
  ['books', 'Amount in customer’s books', formatUsd],
  ['maxFee', 'Highest fee allowed', formatUsd],
  ['fee', 'Winning fee', formatUsd],
  ['advance', 'Cash to supplier', formatUsd],
  ['reason', 'Refusal reason', (v) => REASON[v] ?? 'Refused'],
];
const PUBLIC_ROWS = [['supplier', 'Supplier address'], ['customer', 'Customer address'], ['decision', 'Decision'], ['winner', 'Winning lender'], ['repaid', 'Repayment']];

const slats = (n) => h('span', { class: 'slats', 'aria-hidden': 'true' }, Array.from({ length: n }, (_, i) => h('i', { style: `--i:${i}` })));
const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

export function initDemo({ onRecords } = {}) {
  const recorded = Array.isArray(evidence.records) ? evidence.records : [];
  const replayEvents = recordsToEvents(recorded);
  const replayDone = 'Repaid and released. Every step links to its transaction.';
  const playback = createReplay(replayEvents, apply, () => finish(replayDone));
  let current = null;
  let state = replayEvents.reduce(reduce, initialState());
  let records = recorded;
  let selected = 'honest';
  let role = 'supplier';
  let mode = 'replay';
  let running = false;
  let follow = true;
  let token = 0;
  let startedAt = 0;
  let clock = null;
  let doneText = replayEvents.length ? 'Every step links to its transaction on BscScan.' : 'No recorded run is available. Run it live.';

  // ------------------------------------------------------------ static nodes
  const cards = Object.fromEntries(FLOWS.map((flow) => {
    const verdict = h('b');
    const badge = h('span', { class: 'case-icon' });
    badge.innerHTML = icon(flow);
    const el = h('button', { class: 'case', type: 'button', onclick: () => { follow = false; selected = flow; render(); } },
      badge, h('span', { class: 'case-text' }, h('strong', { text: CASES[flow][0] }), verdict), h('span', { class: 'case-arrow', 'aria-hidden': 'true', text: '→' }));
    return [flow, { el, verdict }];
  }));
  $('#cases').append(...FLOWS.map((f) => cards[f].el));

  const cell = (label) => {
    const value = h('span', { class: 'cell-value' });
    return { el: h('div', { class: 'cell', role: 'cell', 'data-col': label }, value, slats(4)), value };
  };
  const rows = [...PUBLIC_ROWS.map(([key, label]) => ({ key, label, open: true })), ...PRIVATE_ROWS.map(([key, label, format]) => ({ key, label, format }))]
    .map((row) => {
      const pub = cell('public');
      const own = cell('role');
      return { ...row, pub, own, el: h('div', { class: 'lr', role: 'row' }, h('span', { class: 'lr-label', role: 'rowheader', text: row.label }), pub.el, own.el) };
    });
  $('#ledger').append(...rows.map((r) => r.el));

  function put(c, content, tone) {
    const sealed = content === null;
    c.el.dataset.state = sealed ? 'sealed' : tone;
    const key = content instanceof Node ? (content.href ?? content.textContent) : content ?? 'Sealed';
    if (c.key === key) return;
    c.key = key;
    c.value.replaceChildren(sealed ? h('span', { class: 'sr-only', text: 'Sealed' }) : content);
  }

  // ------------------------------------------------------------ render
  function publicValue(key, flow, record) {
    const { verdict } = flow;
    const refused = verdict === 'refused';
    if (key === 'supplier' || key === 'customer') {
      if (record?.[key]) return addrLink(record[key], key === 'supplier' ? 'Supplier' : 'Customer');
      return flow.steps.submit?.tx ? 'See first transaction' : 'Waiting';
    }
    if (key === 'decision') return verdict ? (refused ? 'Refused' : 'Accepted') : 'Waiting';
    if (refused) return 'None';
    if (key === 'winner') return flow.winner ? `Lender ${flow.winner}` : 'Waiting';
    return verdict === 'repaid' ? 'Repaid' : 'Waiting';
  }

  function caseNote(name, flow) {
    const d = flow.demo;
    if (!d || !flow.verdict) return CASES[name][1];
    if (name === 'honest') {
      if (flow.fee == null) return '';
      return `The supplier received the invoice amount less a ${formatShare(flow.fee, d.claimed)} fee.`;
    }
    if (flow.verdict !== 'refused' || !flow.reason) return '';
    return Number(flow.reason) === 1
      ? 'The supplier requested ten times the amount in the customer’s books. The public sees only “Refused”.'
      : 'Shared by the demo wallet: this invoice was already pledged to a lender. The public sees only “Refused”.';
  }

  let stepKey = '';
  function renderSteps(flow) {
    const activeStep = current?.flow === selected ? current.step : null;
    const key = selected + activeStep + JSON.stringify(flow.steps);
    if (key === stepKey) return;
    stepKey = key;
    $('#steps').style.setProperty('--count', STEPS[selected].length);
    $('#steps').replaceChildren(...STEPS[selected].map((id) => {
      const s = flow.steps[id];
      const [title, detail] = STEP_TEXT[id];
      const status = s?.state === 'done' ? 'Done' : s?.state === 'running' ? 'In progress' : 'Waiting';
      return h('li', { 'data-state': s?.state ?? 'waiting', 'aria-current': id === activeStep ? 'step' : null },
        h('span', { class: 'step-bar', 'aria-hidden': 'true' }),
        h('strong', { text: title }), h('span', { class: 'step-detail', text: detail }),
        s?.tx ? txLink(s.tx, `${title}, transaction`) : h('span', { class: 'step-wait', text: status }));
    }));
  }

  function renderClock() {
    const n = Math.floor((Date.now() - startedAt) / 1000);
    setText($('#run-count'), `${state.done} of ${TOTAL_STEPS} steps, ${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`);
  }

  function render() {
    for (const f of FLOWS) {
      const flow = state.flows[f];
      const { el, verdict } = cards[f];
      el.setAttribute('aria-pressed', String(f === selected));
      el.dataset.verdict = flow.verdict ?? (state.active?.flow === f ? 'checking' : 'waiting');
      setText(verdict, VERDICT[flow.verdict] ?? (state.active?.flow === f ? 'Checking' : 'Waiting'));
    }
    const flow = state.flows[selected];
    $('#case-panel').dataset.verdict = flow.verdict ?? 'waiting';
    const record = records.find((r) => r.flow === selected && String(r.invoiceId) === flow.invoiceId);
    setText($('#step-title'), CASES[selected][0] + (flow.invoiceId ? ` · #${flow.invoiceId}` : ''));
    renderSteps(flow);
    const seen = visible(role, selected, flow);
    if ('invoice' in seen || 'bookInvoice' in seen) seen.number = seen.invoice ?? seen.bookInvoice;
    for (const row of rows) {
      if (row.open) {
        put(row.pub, publicValue(row.key, flow, record), 'public');
        put(row.own, publicValue(row.key, flow, record), 'public');
        continue;
      }
      put(row.pub, null);
      if (!(row.key in seen)) put(row.own, null);
      else if (seen[row.key] != null) put(row.own, row.format(seen[row.key]), 'lit');
      else put(row.own, flow.verdict === 'refused' || (row.key === 'reason' && flow.verdict) ? 'None' : 'Waiting', 'empty');
    }
    setText($('#role-name'), role === 'lender' && flow.fee == null ? 'Invited lender' : ROLE[role][0]);
    setText($('#role-note'), ROLE[role][1]);
    setText($('#case-note'), caseNote(selected, flow));

    $('#runbar').dataset.mode = mode;
    $('#runbar').dataset.running = String(running);
    setText($('#run-mode'), mode === 'live' ? 'Live' : playback.paused ? 'Paused' : 'Recorded');
    $('#run-fill').style.transform = `scaleX(${state.done / TOTAL_STEPS})`;
    if (running && mode === 'live') renderClock();
    else setText($('#run-count'), `${state.done} of ${TOTAL_STEPS} steps`);
    if (running) {
      const a = state.active;
      if (a) setText($('#run-status'), `${CASES[a.flow][0]}: ${STEP_TEXT[a.step][0].toLowerCase()}`);
      else if (current) {
        const result = current.step === 'decide'
          ? current.accepted ? 'Invoice accepted. Lenders can bid.' : `Refused: ${REASON[current.reason] ?? 'invoice not eligible'}.`
          : REPLAY_RESULT[current.step];
        setText($('#run-status'), result);
      }
      else if (state.done) setText($('#run-status'), `Step ${state.done} complete. Waiting for the next transaction…`);
      else if (!state.done) setText($('#run-status'), mode === 'live' ? 'Starting on BSC testnet' : 'Starting the recorded run');
    } else setText($('#run-status'), doneText);
    $('#playback').hidden = !(running && mode === 'replay');
    $('#stage').classList.toggle('paused', playback.paused);
    setText($('#pause'), playback.paused ? 'Resume' : 'Pause');
    for (const b of $$('[data-run="live"]')) {
      const busy = running && mode === 'live';
      b.disabled = busy;
      setText(b.lastElementChild, busy ? 'Running live' : 'Run live');
    }
    for (const b of $$('[data-run="replay"]')) b.disabled = !replayEvents.length;
  }

  // ------------------------------------------------------------ runs
  function apply(event) {
    if (mode === 'replay') current = event;
    state = reduce(state, event);
    if (follow && state.flows[event.flow]) selected = event.flow;
    render();
  }

  function begin(nextMode, notice = '') {
    playback.stop();
    current = null;
    token += 1;
    $('#stage').classList.add('started');
    mode = nextMode;
    running = true;
    follow = true;
    selected = 'honest';
    records = mode === 'replay' ? recorded : [];
    state = initialState();
    startedAt = Date.now();
    clearInterval(clock);
    if (mode === 'live') clock = setInterval(renderClock, 1000);
    $('#notice').hidden = !notice;
    $('#notice').textContent = notice;
    render();
    return token;
  }

  function finish(text) {
    playback.stop();
    current = null;
    running = false;
    doneText = text;
    clearInterval(clock);
    render();
  }

  function replay(notice) {
    begin('replay', notice);
    playback.start();
  }

  async function live() {
    const mine = begin('live');
    let fresh;
    try {
      fresh = await runLive({
        onEvent: (event) => { if (mine === token) apply(event); },
        onJoin: () => {
          if (mine !== token) return;
          $('#notice').textContent = 'A live run was already going, so you joined it.';
          $('#notice').hidden = false;
        },
        isCurrent: () => mine === token,
      });
    } catch (error) {
      if (mine !== token) return;
      const message = error?.code ? error.message : fallbackMessage('unavailable');
      if (replayEvents.length) replay(message);
      else {
        $('#notice').textContent = 'The live run could not finish, and there is no recorded run to show.';
        $('#notice').hidden = false;
        mode = 'live';
        finish('Live run stopped.');
      }
      return;
    }
    if (mine !== token) return;
    const complete = Array.isArray(fresh) && fresh.every((r) => r?.txs && r.demo)
      ? recordsToEvents(fresh) : [];
    if (!complete.length) return replay(fallbackMessage('failed'));
    records = fresh;
    state = complete.reduce(reduce, initialState());
    finish('Live run finished. Check the transactions below.');
    onRecords?.(fresh);
  }

  for (const b of $$('[data-run]')) {
    b.addEventListener('click', () => {
      if (b.closest('.hero')) {
        $('#stage').scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
        $('#stage-title').focus({ preventScroll: true });
      }
      if (b.dataset.run === 'live') live();
      else replay();
    });
  }
  $('#pause').addEventListener('click', () => {
    playback.toggle();
    if (!playback.paused) {
      follow = true;
      selected = current.flow;
    }
    render();
  });
  $('#skip').addEventListener('click', () => {
    token += 1;
    state = replayEvents.reduce(reduce, initialState());
    if (follow) selected = 'honest';
    finish(replayDone);
    $('#stage-title').focus({ preventScroll: true });
  });
  for (const input of $$('input[name="role"]')) {
    if (input.checked) role = input.value;
    input.addEventListener('change', () => { role = input.value; render(); });
  }

  const contractUrl = explorerAddressUrl(evidence.deployment?.blindFill, evidence.chainId);
  if (contractUrl) Object.assign($('#contract-link'), { href: contractUrl, hidden: false });

  render();
  initSample(recorded);
}

function renderDecision({ demo, outcome, winner }, reveal) {
  const funded = outcome === 'funded';
  const { number, claimed, fee, advance, supplierName, reason, maxFee } = demo;
  const field = (el, value) => {
    el.classList.toggle('concealed', !reveal);
    el.textContent = reveal ? value : 'Sealed';
  };
  $('#cash-label').textContent = funded ? 'Cash to supplier' : 'Amount requested';
  field($('#number'), number);
  field($('#business'), supplierName);
  field($('#cash'), formatUsd(funded ? advance : claimed));
  const rows = funded ? [
    ['Invoice amount', formatUsd(claimed)],
    [reveal ? `Winning fee · ${formatShare(fee, claimed)}` : 'Winning fee', formatUsd(fee)],
    ['Winner', `Lender ${winner}`, true],
  ] : [
    ['Fee limit', formatUsd(maxFee)], ['Refusal reason', Number(reason) === 1 ? 'Invoice mismatch' : REASON[reason]],
    ['Winner', 'None', true],
  ];
  $('#invoice-fields').replaceChildren(...rows.map(([label, value, open]) => {
    const dd = h('dd');
    if (open) dd.textContent = value;
    else field(dd, value);
    return h('div', {}, h('dt', { text: label }), dd);
  }));
}

export function initSample(records) {
  const box = $('#sample');
  const deck = FLOWS.map(flow => records.find(r => r.flow === flow)).filter(r => r?.demo);
  if (!deck.length) { box.hidden = true; return; }
  const invoice = $('.invoice', box);
  const link = $('#sample-invoice-link', box);
  const controls = $$('[data-sample]');
  let view = 'supplier';
  let index = 0;
  const offset = n => (index + n + deck.length) % deck.length;
  function preview(press = true) {
    const reveal = view === 'supplier';
    const { flow, invoiceId, outcome, txs } = deck[index];
    for (const b of controls) b.setAttribute('aria-pressed', String(b.dataset.sample === view));
    for (const b of $$('.backer')) {
      const back = deck[offset(Number(b.dataset.turn))];
      $('b', b).textContent = `File № ${back.invoiceId}`;
    }
    $('#sample-index').textContent = `${index + 1} / ${deck.length}`;
    link.hidden = !/^[1-9]\d{0,17}$/.test(invoiceId);
    if (link.hidden) link.removeAttribute('href');
    else link.setAttribute('href', `#/live/${invoiceId}`);
    if (press) $('#sample-outcome').innerHTML = stamp(outcome === 'funded');
    $('#attempt').textContent = reveal ? CASES[flow][0] : 'Public record';
    $('#hash-bars').innerHTML = hashBars(txs.submit);
    renderDecision(deck[index], reveal);
    box.dataset.view = view;
    box.dataset.outcome = outcome;
  }
  function turn(dir) {
    index = offset(dir);
    preview();
    if (!reduceMotion()) invoice.animate([
      { transform: `translate(${dir * 15}%, -5%) rotate(${dir * 10}deg)`, opacity: .35 },
      { transform: 'translate(0, 0) rotate(0deg)', opacity: 1 },
    ], { duration: 480, easing: 'cubic-bezier(.18,.78,.19,1)' });
  }
  preview();
  for (const b of $$('[data-turn]')) b.addEventListener('click', () => turn(Number(b.dataset.turn)));
  for (const b of controls) b.addEventListener('click', () => {
    if (view === b.dataset.sample) return;
    view = b.dataset.sample;
    preview(false);
  });
  let start;
  invoice.addEventListener('touchstart', e => { start = e.touches[0]; }, { passive: true });
  invoice.addEventListener('touchend', e => {
    if (!start) return;
    const dx = start.clientX - e.changedTouches[0].clientX;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(start.clientY - e.changedTouches[0].clientY)) turn(Math.sign(dx));
    start = null;
  });
}
