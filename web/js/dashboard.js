import { $, $$, h, reduceMotion } from './dom.js';

const ROLES = {
  supplier: {
    kicker: 'Supplier desk',
    title: 'Invoice funding command',
    summary: 'Create the encrypted invoice, follow the customer match, compare quote progress and decrypt the winning advance after settlement.',
    metrics: [
      ['Open pledges', '1'],
      ['Quotes due', '2 of 3'],
      ['Advance received', '21,792.63'],
    ],
    tasks: [
      ['Submit a new encrypted invoice', 'Fingerprint, amount and fee limit are encrypted in the browser.', 'Ready', 'gold'],
      ['Track sealed quotes on INV-2046', 'Two lenders are in. The third slot closes in 11 minutes.', 'Active', 'active'],
      ['Grant auditor access after funding', 'Permanent grant exposes amount, winning fee and advance only.', 'Optional', ''],
    ],
    next: ['Create the next invoice', 'Start with fictitious books, then send the encrypted supplier copy for customer confirmation.'],
    boundary: [
      'You read your own inputs, refusal reason, winning fee and advance.',
      'The public sees addresses, timing, decisions and repayment state.',
      'Losing lender fees stay sealed forever.',
    ],
    rows: [
      ['INV-2048', 'Awaiting customer copy', '', 'Customer confirms books'],
      ['INV-2046', 'Quoting', 'gold', 'Third sealed fee or deadline'],
      ['INV-2041', 'Funded', '', 'Customer repayment window'],
    ],
  },
  customer: {
    kicker: 'Customer desk',
    title: 'Payables confirmation room',
    summary: 'Confirm only invoices in your books, watch pledge status, repay the winning lender and release the financing lock.',
    metrics: [
      ['Copies due', '1'],
      ['Repayments open', '1'],
      ['Pledged exposure', 'Encrypted'],
    ],
    tasks: [
      ['Confirm INV-2048 from your books', 'Your encrypted copy is compared without opening either version.', 'Due now', 'gold'],
      ['Repay INV-2041 to lender 1', 'Repayment releases the supplier pledge after the signed clear result.', 'Active', 'active'],
      ['Review mismatch refusal INV-2044', 'Only you and the supplier can decrypt the refusal reason.', 'Done', ''],
    ],
    next: ['Confirm the waiting invoice', 'Check the reference and amount against your own accounting records before encrypting the customer copy.'],
    boundary: [
      'You read your own books and the reason for a refusal.',
      'You never see lender fees or the supplier maximum fee.',
      'Public observers still see wallet addresses and timing.',
    ],
    rows: [
      ['INV-2048', 'Confirmation due', 'gold', 'Encrypt customer copy'],
      ['INV-2044', 'Refused', 'stop', 'Reason available privately'],
      ['INV-2041', 'Repayment open', '', 'Pay face value to winner'],
    ],
  },
  lender: {
    kicker: 'Lender desk',
    title: 'Sealed quote workspace',
    summary: 'Decrypt accepted invoice amounts, prefund the full face value, submit one encrypted fee and track escrow or refunds.',
    metrics: [
      ['Invitations', '3'],
      ['Escrow locked', 'Encrypted'],
      ['Refunds pending', '0'],
    ],
    tasks: [
      ['Quote on INV-2046 before the deadline', 'The contract accepts one encrypted fee with full face-value escrow.', 'Active', 'gold'],
      ['Decrypt accepted amount for INV-2047', 'Only invited lenders can read the amount after acceptance.', 'Ready', 'active'],
      ['Watch refund for losing quote INV-2041', 'Losing escrow returns atomically during settlement.', 'Watching', ''],
    ],
    next: ['Seal your fee for INV-2046', 'Decrypt the amount first. Quoting locks the full amount until settlement or expiry.'],
    boundary: [
      'You read the accepted amount, your own fee, escrow and refund.',
      'The winner also reads the supplier advance after settlement.',
      'Other lenders never see your losing fee.',
    ],
    rows: [
      ['INV-2047', 'Accepted', '', 'Decrypt amount, then quote'],
      ['INV-2046', 'Quote open', 'gold', 'Submit encrypted fee'],
      ['INV-2041', 'Settled', '', 'Escrow refunded'],
    ],
  },
  auditor: {
    kicker: 'Auditor desk',
    title: 'Evidence review file',
    summary: 'Inspect permanent grants on funded invoices. The file exposes the invoice amount, winning fee and advance without opening losing quotes.',
    metrics: [
      ['Permanent grants', '1'],
      ['Readable fields', '3'],
      ['Losing quotes', 'Hidden'],
    ],
    tasks: [
      ['Review funded invoice INV-2041', 'Grant active. Amount, winning fee and advance can be decrypted.', 'Ready', 'gold'],
      ['Verify public receipts', 'Check ordered decisions and repayment events against BSC testnet.', 'Active', 'active'],
      ['Request grant for INV-2039', 'The supplier must grant access onchain. It cannot be undone.', 'Waiting', ''],
    ],
    next: ['Open the granted evidence file', 'Decrypt only the funded invoice fields covered by the supplier’s permanent auditor grant.'],
    boundary: [
      'You read amount, winning fee and advance after a grant.',
      'You cannot read the supplier fee limit or losing lender quotes.',
      'Every grant is public as an onchain access event.',
    ],
    rows: [
      ['INV-2041', 'Grant active', 'gold', 'Amount, fee and advance'],
      ['INV-2039', 'Grant requested', '', 'Waiting for supplier'],
      ['INV-2032', 'No access', 'stop', 'Public receipt only'],
    ],
  },
};

const task = ([title, detail, state, tone]) => h('li', {},
  h('strong', { text: title }),
  h('p', { text: detail }),
  h('span', { class: 'dash-task-state', 'data-tone': tone, text: state }),
);

export function initDashboard() {
  const root = $('#dashboard-root');
  if (!root) return;
  let currentRole = 'supplier';

  function render(role) {
    currentRole = role;
    const data = ROLES[role];
    for (const tab of $$('[data-role]', root)) tab.setAttribute('aria-selected', String(tab.dataset.role === role));
    for (const nav of $$('[data-role-link]', root)) nav.dataset.active = String(nav.dataset.roleLink === role);
    $('#role-kicker').textContent = data.kicker;
    $('#role-title').textContent = data.title;
    $('#role-summary').textContent = data.summary;
    $('#role-metrics').replaceChildren(...data.metrics.map(([label, value]) => h('div', {},
      h('dt', { text: label }), h('dd', { text: value }))));
    $('#role-tasks').replaceChildren(...data.tasks.map(task));
    $('#next-title').textContent = data.next[0];
    $('#next-detail').textContent = data.next[1];
    $('#role-boundary').replaceChildren(...data.boundary.map((line) => h('li', { text: line })));
    $('#ledger-rows').replaceChildren(...data.rows.map(([invoice, stage, tone, next]) => h('tr', {},
      h('td', { text: invoice }),
      h('td', {}, h('span', { class: 'dash-stage', 'data-tone': tone, text: stage })),
      h('td', { text: next }))));
  }

  for (const tab of $$('[data-role]', root)) tab.addEventListener('click', () => render(tab.dataset.role));
  for (const nav of $$('[data-role-link]', root)) nav.addEventListener('click', () => render(nav.dataset.roleLink));
  for (const jump of $$('[data-jump]', root)) jump.addEventListener('click', () => {
    document.getElementById(jump.dataset.jump)?.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
  });

  let claimed = false;
  let authorized = false;
  const claimButton = $('#claim-test');
  const authorizeButton = $('#authorize-test');
  const status = $('#claim-status');
  const steps = Object.fromEntries($$('[data-claim-step]', root).map((step) => [step.dataset.claimStep, step]));

  function refreshClaimFlow() {
    const active = !claimed ? 'claim' : !authorized ? 'authorize' : 'desk';
    for (const [name, step] of Object.entries(steps)) {
      step.dataset.state = name === active ? 'ready' : '';
      const complete = (name === 'claim' && claimed) || (name === 'authorize' && authorized) || (name === 'desk' && authorized);
      step.querySelector('b').textContent = complete ? '✓' : name === 'claim' ? '01' : name === 'authorize' ? '02' : '03';
    }
    claimButton.disabled = claimed;
    authorizeButton.disabled = !claimed || authorized;
    claimButton.textContent = claimed ? 'Test tokens claimed' : 'Claim 1M test tokens';
    authorizeButton.textContent = authorized ? 'Desk authorized' : 'Authorize for 24h';
  }

  claimButton.addEventListener('click', () => {
    claimed = true;
    status.textContent = 'Mock claim complete. The next step is operator authorization; no transaction was sent.';
    refreshClaimFlow();
  });
  authorizeButton.addEventListener('click', () => {
    if (!claimed) return;
    authorized = true;
    status.textContent = 'Mock authorization complete. In production this returns the user to the correct role desk.';
    refreshClaimFlow();
  });

  render(currentRole);
  refreshClaimFlow();
}
