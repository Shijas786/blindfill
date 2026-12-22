import evidence from '../evidence.json' with { type: 'json' };
import { $, h } from './dom.js';
import { loadAdapter, normalizeDeployment, normalizeRecord } from './evidence.js';
import { addrLink, createVerifyControl, fact, txLink } from './links.js';
import { exampleNames, initDesk } from './desk.js';

function disclosedFigures(record) {
  const fields = [['Invoice claim', 'claimed'], ['Customer books', 'books']];
  if (record.winner) fields.push(['Winning fee', 'fee'], ['Cash to supplier', 'advance']);
  if (!fields.every(([, key]) => /^\d{1,20}$/.test(record.demo?.[key]))) return null;
  return h('details', {}, h('summary', { text: 'Disclosed amounts · cUSDCMock' }),
    h('dl', {}, fields.map(([label, key]) => {
      const amount = BigInt(record.demo[key]);
      return fact(label, `${(amount / 1000000n).toLocaleString('en-US')}.${String(amount % 1000000n).padStart(6, '0')}`);
    })),
    h('p', { text: 'Disclosed by the run, not verified by the public proof.' }));
}

function receipt(record, checks, load) {
  const r = normalizeRecord(record);
  if (!r.valid) return h('p', { text: r.problems.join('. ') });
  const { button: verify, verdict, run } = createVerifyControl(record, load);
  checks.push(run);
  return h('article', { class: 'desk-panel ev-card', 'data-verdict': r.winner ? 'funded' : 'refused' },
    h('h2', { text: `#${r.invoiceId} · ${exampleNames[r.flow] ?? 'Invoice'}` }),
    h('strong', { text: r.winner ? `Funded by lender ${r.winner} · Repaid` : 'Refused' }),
    disclosedFigures(record),
    h('dl', {}, fact('Supplier', addrLink(r.supplier)), fact('Customer', addrLink(r.customer)),
      r.lenders.map((a, i) => fact(`Lender ${i + 1}`, addrLink(a)))),
    h('ol', {}, r.steps.map((s) => h('li', {}, h('b', { text: `${s.label} ` }), txLink(s.hash, s.label), h('p', { text: s.detail })))),
    h('div', { class: 'desk-row' }, verify, h('a', { text: 'Inspect invoice →', href: `#/live/${r.invoiceId}` })), verdict);
}

export function initReceipts(wallet, load = loadAdapter) {
  const desk = initDesk($('#live-root'), wallet);
  let latest = [];
  let rendered;
  let generation = 0;
  const deploy = normalizeDeployment(evidence.deployment);
  function show() {
    if (rendered === latest) return;
    rendered = latest;
    const current = ++generation;
    const checks = [];
    const button = $('#evidence-retry');
    const status = $('#adapter-status');
    function report(state, text) {
      status.dataset.state = state;
      status.querySelector('span').textContent = text;
      button.disabled = state === 'loading';
    }
    $('#deploy-root').replaceChildren(h('div', { class: 'desk-panel' },
      h('h2', { text: 'BSC testnet · Chain 97' }),
      h('dl', {}, deploy.contracts.map((c) => fact(c.name, h('span', {}, addrLink(c.address), c.tx && ' · ', c.tx && txLink(c.tx, 'Deployment'))))),
      h('p', { text: 'Verify checks the contract code, parties, events and signed decisions. It cannot verify the disclosed amounts or refusal reasons: those stay encrypted onchain.' })));
    const cards = (label, records) => [h('h2', { text: label }), h('div', { class: 'desk-grid' }, records.map((r) => receipt(r, checks, load)))];
    $('#evidence-root').replaceChildren(...(latest.length ? cards('Latest live run', latest) : []), ...cards('Recorded run', evidence.records));
    button.textContent = 'Verify all';
    report('idle', `${checks.length} invoices · No wallet needed`);
    button.onclick = async () => {
      report('loading', 'Checking BSC receipts and signatures…');
      const states = await Promise.all(checks.map((check) => check()));
      if (current !== generation) return;
      const confirmed = states.filter((s) => s === 'verified').length;
      const complete = confirmed === checks.length;
      report(complete ? 'ready' : 'error', `${confirmed} of ${checks.length} verified${complete ? ' on BSC testnet' : ' · See details below'}`);
    };
  }
  return {
    show, ...desk,
    setRecords(records) {
      latest = records;
      desk.setRecords?.(records);
      if (location.hash.startsWith('#/receipts') || location.hash.startsWith('#/verify')) show();
    },
  };
}
