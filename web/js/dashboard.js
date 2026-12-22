import { $, $$, h, reduceMotion } from './dom.js';
import { availableActions, exactAmount, exampleNames, FAUCET } from './desk.js';
import { loadAdapter } from './evidence.js';
import { createVerifyControl, txLink } from './links.js';
import evidence from '../evidence.json' with { type: 'json' };
import { shortAddress } from './wallet.js';
import { readDeskStats, stageGroup } from './stats.js';

const ROLE_DATA = {
  supplier: {
    kicker: 'Supplier desk',
    title: 'Fund an invoice',
    summary: 'Send an encrypted invoice, follow its decision and settlement, then grant auditor access only when needed.',
    metrics: [['Needs test tokens', 'No'], ['Reads', 'Own inputs, fee and advance'], ['Main action', 'Encrypt invoice']],
    steps: [
      ['Create an encrypted invoice', 'Encrypt the fingerprint, amount and maximum fee in the browser before submission.'],
      ['Follow confirmation and settlement', 'The customer confirms its own books; signed results and sealed quotes move the invoice through the desk.'],
      ['Grant auditor access after funding', 'A permanent grant shares the amount, winning fee and advance on one funded invoice.'],
    ],
    next: ['Encrypt an invoice', 'Use your own records, then share the onchain ID with the customer and invited lenders.'],
    boundary: [
      'You read your own inputs, refusal reason, winning fee and advance.',
      'The public sees addresses, timing, decisions and repayment status.',
      'Losing lender fees stay private.',
    ],
    actions: [
      null,
      ['supplier', 'Checking', 'publishDecision'],
      ['supplier', 'Funded', 'audit', { winner: 1 }],
    ],
  },
  customer: {
    kicker: 'Customer desk',
    title: 'Confirm from your books',
    summary: 'Check the supplier copy against your own records, repay the winning lender and finish the signed repayment check.',
    metrics: [['Needs test tokens', 'Yes for repayment'], ['Reads', 'Own books, refusal reason'], ['Main action', 'Confirm invoice']],
    steps: [
      ['Confirm the invoice copy', 'Encrypt the supplier name, reference and amount from your books; never confirm an unsupported claim.'],
      ['Repay the winning lender', 'After funding, repay the full invoice amount to the winner to clear the pledge.'],
      ['Finish the repayment check', 'The signed result confirms repayment and releases the pledge.'],
    ],
    next: ['Check your records', 'Open the invoice in the live desk and encrypt a customer copy only when all fields match your books.'],
    boundary: [
      'You read your own books and the reason for a refusal.',
      'You cannot read the supplier fee limit or lender fees.',
      'The public sees wallet addresses and timing.',
    ],
    actions: [
      ['customer', 'Submitted', 'confirm'],
      ['customer', 'Funded', 'repay'],
      ['customer', 'Repaying', 'finishRepayment'],
    ],
  },
  lender: {
    kicker: 'Lender desk',
    title: 'Compete with a sealed fee',
    summary: 'Read an accepted invoice amount, lock the full amount in escrow and submit one encrypted fee.',
    metrics: [['Needs test tokens', 'Yes'], ['Reads', 'Amount, own fee, escrow'], ['Main action', 'Seal a fee']],
    steps: [
      ['Claim tokens and authorize', 'cUSDCMock is needed to escrow the full invoice amount for a quote.'],
      ['Decrypt and quote', 'After acceptance, read the amount and submit one encrypted fee backed by full-value escrow.'],
      ['Follow settlement', 'The winner receives the fee; losing escrow is refunded. A winning lender may waive repayment.'],
    ],
    next: ['Prepare your test wallet', 'Claim cUSDCMock and authorize BlindFill before opening a quote in the live desk.'],
    boundary: [
      'You read the accepted amount, your own fee, escrow and refund.',
      'The winning lender also reads the advance after settlement.',
      'Other lenders never see your losing fee.',
    ],
    actions: [
      ['lender', 'Quoting', 'quote', { quotes: 0, slot: 1, quotedAt: [0, 0, 0] }],
      ['lender', 'Quoting', 'closeQuotes', { quotes: 3 }],
      ['lender', 'Funded', 'releasePledge', { slot: 1, winner: 1 }],
    ],
  },
  auditor: {
    kicker: 'Auditor desk',
    title: 'Review a granted record',
    summary: 'Inspect the fields a supplier has permanently shared on one funded invoice and compare its public transaction record.',
    metrics: [['Needs test tokens', 'No'], ['Reads', 'Granted amount, fee, advance'], ['Main action', 'Review a grant']],
    steps: [
      ['Receive a supplier grant', 'The supplier grants permanent access on a funded invoice; the grant cannot be undone.'],
      ['Decrypt granted fields', 'Read only the amount, winning fee and advance included in that grant.'],
      ['Check public receipts', 'Verify the onchain decisions and transaction sequence without access to losing quotes.'],
    ],
    next: ['Open a granted invoice', 'Use the live desk to read the fields shared by the supplier; public receipts are available without a wallet.'],
    boundary: [
      'A grant can reveal amount, winning fee and advance only.',
      'The maximum fee, fingerprint and losing quotes are not included.',
      'Every grant is a public onchain access event.',
    ],
    actions: [],
  },
};

const ROLE_ORDER = ['supplier', 'customer', 'lender', 'auditor'];
const ACTION_DEFAULTS = { quotes: 3, slot: 1, winner: 1, quotedAt: [0, 0, 0], chainTime: 200_000, pendingSince: 0 };

const actionIsAvailable = ([role, stage, action, overrides = {}]) =>
  availableActions({ ...ACTION_DEFAULTS, role, stage, ...overrides }).includes(action);

const task = ([title, detail], index) => h('li', {},
  h('strong', { text: title }),
  h('p', { text: detail }),
  h('span', { class: 'dash-task-state', text: `Step ${index + 1}` }),
);

const faucetLink = (label = 'Get tBNB for gas ↗') =>
  h('a', { href: FAUCET, target: '_blank', rel: 'noopener noreferrer', text: label });

export function initDashboard(wallet, load = loadAdapter, readStats = readDeskStats) {
  const root = $('#dashboard-root');
  if (!root) return;
  const $root = (selector) => $(selector, root);
  const records = evidence.records;
  const recordIds = new Set(records.map((record) => String(record.invoiceId)));
  let liveInvoices = [];

  const metricIds = ['#metric-records', '#metric-funded', '#metric-refused', '#metric-open'];
  function showStats(stats) {
    const values = stats ? [`${stats.total}`, stats.funded, stats.refused, stats.open] : ['—', '—', '—', '—'];
    metricIds.forEach((id, i) => {
      const value = $root(id);
      value.textContent = String(values[i]);
      const scope = stats?.partial && i > 0 ? `Among the newest ${stats.invoices.length} invoices` : '';
      value.title = scope;
      if (scope) value.setAttribute('aria-label', `${values[i]}. ${scope}`); else value.removeAttribute('aria-label');
    });
    $root('#dash-ledger-title').textContent = stats?.partial ? `Latest invoices · counts cover the newest ${stats.invoices.length}` : 'Latest invoices';
  }
  async function refreshStats() {
    try {
      const stats = await readStats(evidence.deployment.blindFill);
      showStats(stats);
      liveInvoices = stats.invoices.filter((v) => !recordIds.has(v.invoiceId)).slice(0, 6);
      renderRole(currentRole);
    } catch {
      showStats(null);
    }
  }
  showStats(null);

  let currentRole = 'supplier';
  let chain;
  let chainPromise;
  let generation = 0;
  let walletRead = 0;
  let busy = false;
  let pendingAction = null;
  let claimedInTab = false;
  let authorized = null;
  let holdsTokens = false;
  let balanceValue = null;
  let lastDecrypted = null;
  let gasBalance = null;
  let lastAddress = wallet.state.address;
  const verifyControls = new Map();

  function verifyControl(record) {
    const key = String(record.invoiceId);
    if (!verifyControls.has(key)) verifyControls.set(key, createVerifyControl(record, getChain, { className: 'desk-btn dash-verify-btn' }));
    return verifyControls.get(key);
  }

  function currentFor(address, epoch) {
    return () => generation === epoch && wallet.state.address === address;
  }

  function getChain() {
    chainPromise ??= Promise.resolve().then(load).then((mod) => {
      chain = mod;
      return mod;
    }).catch((error) => {
      chainPromise = null;
      throw error;
    });
    return chainPromise;
  }

  function renderBalance() {
    const balance = $root('#dash-balance');
    const note = $root('#dash-balance-note');
    if (balanceValue == null) {
      balance.textContent = 'Encrypted';
      note.textContent = 'Decrypt to read your balance.';
      return;
    }
    balance.textContent = `${exactAmount(balanceValue)} cUSDCMock`;
    const hide = h('button', {
      class: 'dash-hide-balance',
      type: 'button',
      text: 'Hide',
      onclick() {
        balanceValue = null;
        renderBalance();
        statusMessage('Balance hidden.');
      },
    });
    hide.disabled = busy;
    note.replaceChildren('Shown in this tab only · ', hide);
  }

  function renderGas() {
    const slot = $root('#dash-gas');
    slot.replaceChildren('tBNB for gas: ');
    if (gasBalance == null) {
      slot.append('—');
      return;
    }
    const amount = BigInt(gasBalance);
    slot.append(`${Number(amount) / 1e18 === 0 ? '0' : (Number(amount) / 1e18).toFixed(4)} tBNB`);
    if (amount === 0n) slot.append(' · ', faucetLink());
  }

  function updateChecklist() {
    const connected = Boolean(wallet.state.address);
    const claimDone = claimedInTab || (lastDecrypted != null ? lastDecrypted > 0n : holdsTokens);
    const states = {
      claim: !connected ? 'Needs wallet' : pendingAction === 'claim' ? 'Pending' : claimDone ? 'Done' : 'Next',
      authorize: !connected ? 'Needs wallet' : pendingAction === 'authorize' ? 'Pending' : authorized ? 'Done' : claimDone ? 'Next' : 'Waiting',
      desk: !connected ? 'Needs wallet' : claimDone && authorized ? 'Next' : 'Waiting',
    };
    for (const [step, label] of Object.entries(states)) {
      const item = $root(`[data-claim-step="${step}"]`);
      const pill = $('.dash-step-state', item);
      pill.textContent = label;
      item.dataset.state = label === 'Done' ? 'done' : label === 'Pending' ? 'pending' : label === 'Next' ? 'ready' : '';
    }
  }

  function syncRoleLinks() {
    const label = `${currentRole[0].toUpperCase()}${currentRole.slice(1)}`;
    const href = `#/live/${currentRole}`;
    for (const selector of ['#open-role-desk', '#next-role-link']) {
      const link = $root(selector);
      if (!link) continue;
      link.href = href;
      link.textContent = `Open ${label} desk →`;
    }
  }

  function renderWallet() {
    const address = wallet.state.address;
    const claimDone = claimedInTab || (lastDecrypted != null ? lastDecrypted > 0n : holdsTokens);
    $root('#dash-wallet').textContent = address ? shortAddress(address) : 'Not connected';
    $root('#connect-dashboard').hidden = Boolean(address);
    for (const selector of ['#claim-test', '#authorize-test', '#decrypt-balance']) {
      $root(selector).hidden = !address;
      $root(selector).disabled = busy || !address;
    }
    const openDesk = $root('#open-role-desk');
    if (openDesk) openDesk.hidden = !address || !claimDone;
    $root('#connect-dashboard').disabled = busy || Boolean(address);
    $root('#claim-test').disabled = busy;
    $root('#authorize-test').disabled = busy || authorized === true;
    $root('#decrypt-balance').disabled = busy;
    $root('#dash-gas').hidden = false;
    renderGas();
    renderBalance();
    updateChecklist();
    syncRoleLinks();
  }

  function statusMessage(...children) {
    $root('#claim-status').replaceChildren(...children);
  }

  function disconnectedStatus() {
    statusMessage('Connect a wallet with tBNB for gas to start. ', faucetLink());
  }

  function renderRole(role, { focus = false } = {}) {
    currentRole = role;
    const data = ROLE_DATA[role];
    const selectedTab = $root(`#tab-${role}`);
    for (const tab of $$('[data-role]', root)) {
      const selected = tab.dataset.role === role;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    for (const nav of $$('[data-role-link]', root)) nav.dataset.active = String(nav.dataset.roleLink === role);
    $root('#role-panel').setAttribute('aria-labelledby', selectedTab.id);
    $root('#role-kicker').textContent = data.kicker;
    $root('#role-title').textContent = data.title;
    $root('#role-summary').textContent = data.summary;
    $root('#role-metrics').replaceChildren(...data.metrics.map(([label, value]) => h('div', {},
      h('dt', { text: label }), h('dd', { text: value }))));
    const steps = data.steps.map((entry, index) => {
      const action = data.actions[index];
      if (!action || actionIsAvailable(action)) return entry;
      return [entry[0], `${entry[1]} Check the live desk for the available action.`];
    });
    $root('#role-tasks').replaceChildren(...steps.map(task));
    $root('#next-title').textContent = data.next[0];
    $root('#next-detail').textContent = data.next[1];
    syncRoleLinks();
    $root('#role-boundary').replaceChildren(...data.boundary.map((line) => h('li', { text: line })));
    const liveRows = liveInvoices.map((v) => {
      const group = stageGroup(v.stage);
      return h('tr', {},
        h('td', {}, h('a', { href: `#/live/${v.invoiceId}`, text: `#${v.invoiceId}` })),
        h('td', {}, h('span', {
          class: 'dash-stage',
          'data-tone': group === 'funded' ? 'gold' : group === 'refused' ? 'stop' : undefined,
          text: v.winner ? `${v.stage} · Lender ${v.winner}` : v.stage,
        })),
        h('td', { text: group === 'funded' || group === 'refused' ? roleAccess(role, group === 'funded') : group === 'open' ? pendingAccess(role) : 'Public record only; nothing was funded' }),
        h('td', { class: 'dash-verify-cell' }, h('a', { class: 'desk-btn dash-verify-btn', href: `#/live/${v.invoiceId}`, text: 'Open invoice' })));
    });
    $root('#ledger-rows').replaceChildren(...liveRows, ...records.map((record) => {
      const isFunded = record.outcome === 'funded';
      const reason = record.demo.reason === 1 ? 'mismatch' : 'already pledged';
      const result = isFunded ? 'Funded' : `Refused: ${reason}`;
      const proof = verifyControl(record);
      return h('tr', {},
        h('td', {}, h('a', { href: `#/live/${record.invoiceId}`, text: `#${record.invoiceId}` })),
        h('td', {}, h('span', {
          class: 'dash-stage',
          'data-tone': isFunded ? 'gold' : 'stop',
          title: isFunded ? undefined : exampleNames[record.flow],
          'aria-label': isFunded ? result : `${result} (${exampleNames[record.flow]})`,
          text: result,
        })),
        h('td', { text: roleAccess(role, isFunded) }),
        h('td', { class: 'dash-verify-cell' }, proof.button, proof.verdict));
    }));
    if (focus) selectedTab.focus();
  }

  function roleAccess(role, isFunded) {
    if (role === 'supplier') return isFunded ? 'Own inputs, winning fee and advance' : 'Own inputs and refusal reason';
    if (role === 'customer') return isFunded ? 'Own books' : 'Own books and refusal reason';
    if (role === 'lender') return isFunded ? 'Accepted amount, own fee and escrow; winner also reads advance' : 'Public result; no accepted amount';
    return isFunded ? 'Amount, fee and advance after supplier grant' : 'No grant fields on a refused invoice';
  }

  function pendingAccess(role) {
    if (role === 'supplier') return 'Own inputs; fee and advance once funded';
    if (role === 'customer') return 'Own books';
    if (role === 'lender') return 'Own sealed fee and escrow';
    return 'Nothing to grant until the invoice is funded';
  }

  const roleTabs = $$('[data-role]', root);
  roleTabs.forEach((tab, index) => {
    tab.addEventListener('click', () => renderRole(tab.dataset.role));
    tab.addEventListener('keydown', (event) => {
      let next = null;
      if (event.key === 'ArrowRight') next = (index + 1) % roleTabs.length;
      else if (event.key === 'ArrowLeft') next = (index + roleTabs.length - 1) % roleTabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = roleTabs.length - 1;
      if (next == null) return;
      event.preventDefault();
      renderRole(roleTabs[next].dataset.role, { focus: true });
    });
  });
  const roleSection = $root('#role-section');
  for (const nav of $$('[data-role-link]', root)) nav.addEventListener('click', () => {
    renderRole(nav.dataset.roleLink);
    roleSection.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
  });
  for (const jump of $$('[data-jump]', root)) jump.addEventListener('click', () => {
    document.getElementById(jump.dataset.jump)?.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
  });

  async function readWalletState(epoch, address, txHash = null) {
    const read = ++walletRead;
    const walletCurrent = currentFor(address, epoch);
    const current = () => read === walletRead && walletCurrent();
    let adapter;
    try {
      adapter = await getChain();
      if (!current()) return;
      const [gasResult, authorizationResult, tokenBalanceResult] = await Promise.allSettled([
        adapter.readGasBalance(),
        adapter.isAuthorized(),
        adapter.hasConfidentialBalance(),
      ]);
      if (!current()) return;
      const errors = [];
      if (gasResult.status === 'fulfilled') gasBalance = gasResult.value;
      else errors.push(gasResult.reason);
      if (authorizationResult.status === 'fulfilled') authorized = authorizationResult.value;
      else errors.push(authorizationResult.reason);
      if (tokenBalanceResult.status === 'fulfilled') holdsTokens = tokenBalanceResult.value;
      else errors.push(tokenBalanceResult.reason);
      renderWallet();
      const roleLabel = `${currentRole[0].toUpperCase()}${currentRole.slice(1)}`;
      const nextStep = authorized
        ? [' · Next: ', h('a', { href: `#/live/${currentRole}`, text: `Open ${roleLabel} desk →` })]
        : [' · Next: authorize BlindFill for 24h, or ', h('a', { href: `#/live/${currentRole}`, text: `open ${roleLabel} desk →` })];
      if (txHash) statusMessage('Confirmed · ', txLink(txHash), ...nextStep);
      else if (errors.length) statusMessage(adapter.errorMessage(errors[0]));
      else if (BigInt(gasBalance ?? 0) === 0n) statusMessage('Wallet connected. Get tBNB for gas before sending a transaction. ', faucetLink());
      else statusMessage('Wallet connected. Choose a role below and open its desk.');
      if (errors.length && txHash) statusMessage('Confirmed · ', txLink(txHash), ' · ', adapter.errorMessage(errors[0]));
    } catch (error) {
      if (current()) statusMessage(adapter?.errorMessage(error) ?? String(error?.message ?? error));
    }
  }

  async function connectWallet() {
    if (busy) return;
    busy = true;
    const address = wallet.state.address;
    const epoch = ++generation;
    const current = currentFor(address, epoch);
    renderWallet();
    statusMessage('Connecting wallet…');
    try {
      const connected = await wallet.connect();
      if (current()) statusMessage(connected ? 'Wallet connected. Reading its status…' : wallet.state.message || 'Wallet not connected. Try again.');
    } catch (error) {
      if (current()) statusMessage(chain?.errorMessage(error) ?? String(error?.message ?? error));
    } finally {
      if (current()) {
        busy = false;
        renderWallet();
      }
    }
  }

  async function run(action) {
    if (busy || !wallet.state.address) return;
    const address = wallet.state.address;
    const epoch = generation;
    const current = currentFor(address, epoch);
    busy = true;
    pendingAction = action;
    renderWallet();
    const onStatus = (text) => { if (current()) statusMessage(text); };
    onStatus('Waiting for your wallet…');
    let txHash = null;
    try {
      const adapter = await getChain();
      if (!current()) return;
      if (action === 'decrypt') {
        const value = await adapter.readMyBalance();
        if (!current()) return;
        lastDecrypted = BigInt(value);
        balanceValue = lastDecrypted;
        renderWallet();
        statusMessage('Balance decrypted for this tab.');
        return;
      }
      const result = await adapter[action === 'claim' ? 'claimUsdc' : 'authorize']({
        viewCurrent: current,
        onStatus,
      });
      if (!current()) return;
      if (action === 'claim') {
        claimedInTab = true;
        lastDecrypted = null;
        balanceValue = null;
      }
      txHash = result.hash;
      pendingAction = null;
      renderWallet();
      await readWalletState(epoch, address, txHash);
    } catch (error) {
      if (current()) statusMessage(chain?.errorMessage(error) ?? String(error?.message ?? error));
    } finally {
      if (current()) {
        busy = false;
        pendingAction = null;
        renderWallet();
      }
    }
  }

  $root('#connect-dashboard').addEventListener('click', connectWallet);
  $root('#claim-test').addEventListener('click', () => run('claim'));
  $root('#authorize-test').addEventListener('click', () => run('authorize'));
  $root('#decrypt-balance').addEventListener('click', () => run('decrypt'));

  wallet.subscribe((state) => {
    if (state.address !== lastAddress) {
      lastAddress = state.address;
      generation++;
      busy = false;
      pendingAction = null;
      claimedInTab = false;
      authorized = null;
      holdsTokens = false;
      lastDecrypted = null;
      balanceValue = null;
      gasBalance = null;
      renderWallet();
      if (state.address) {
        statusMessage('Reading your wallet on BSC testnet…');
        readWalletState(generation, state.address);
      } else disconnectedStatus();
    } else {
      renderWallet();
    }
  });

  $root('#claim-status').textContent = '';
  renderRole(currentRole);
  renderWallet();
  if (lastAddress) readWalletState(generation, lastAddress);
  else disconnectedStatus();

  return {
    show() {
      refreshStats();
      const address = wallet.state.address;
      if (!address || busy) return;
      balanceValue = null;
      lastDecrypted = null;
      renderWallet();
      statusMessage('Reading your wallet on BSC testnet…');
      return readWalletState(generation, address);
    },
  };
}
