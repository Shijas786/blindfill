import { h } from './dom.js';
import { loadAdapter } from './evidence.js';
import { addrLink, createVerifyControl, fact, txLink } from './links.js';
import { parseAmount } from './money.js';
import { isModuleLoadError, RELOAD_MESSAGE } from './network.js';
import evidence from '../evidence.json' with { type: 'json' };

export const exampleNames = { honest: 'Matching invoice', inflated: 'Tenfold claim', repledged: 'Second pledge' };

export const FAUCET = 'https://www.bnbchain.org/en/testnet-faucet';

export function exactAmount(value) {
  const cents = String(value % 1000000n).padStart(6, '0').replace(/0{1,4}$/, '');
  return `${(value / 1000000n).toLocaleString('en-US')}.${cents}`;
}

const panel = (title, ...children) => h('section', { class: 'desk-panel' }, h('h2', { text: title }), ...children);
const row = (...children) => h('div', { class: 'desk-row' }, ...children);
const note = (text) => h('p', { text });
const button = (text, onclick, primary = false) => h('button', { class: `desk-btn${primary ? ' solid' : ''}`, type: 'button', text, onclick });
const reloadPrompt = () => [note(RELOAD_MESSAGE), button('Reload page', () => location.reload(), true)];
const field = (label, name, value = '', placeholder = '') =>
  h('label', {}, label, h('input', { name, value, placeholder, required: true, autocomplete: 'off', maxlength: 120 }));

function units(value, options) {
  const result = parseAmount(value, options);
  if (!result.ok) throw new Error(result.error);
  return result.units;
}

export function availableActions(v) {
  const list = [];
  if (v.stage === 'Submitted' && (v.role === 'customer' || (v.testCustomer && v.role === 'supplier'))) list.push('confirm');
  if (v.stage === 'Checking') list.push('publishDecision');
  if (v.stage === 'Quoting') {
    if (v.quotes === 3 || v.chainTime >= v.quoteDeadline) list.push('closeQuotes');
    else if (v.testLenders && !v.quotes) list.push('quoteWithTestLenders');
    else if (v.slot && !v.quotedAt[v.slot - 1]) list.push('quote');
  }
  if (v.stage === 'Closed') list.push('settleInvoice');
  if (v.stage === 'Funded') {
    if (v.role === 'customer' || v.testCustomer) list.push('repay');
    if (v.slot === v.winner) list.push('releasePledge');
  }
  if (v.stage === 'Repaying') list.push('finishRepayment');
  if (['Checking', 'Closed'].includes(v.stage) && v.chainTime >= v.pendingSince + 86400) list.push('expireInvoice');
  if (v.role === 'supplier' && v.winner) list.push('audit');
  return list;
}

const labels = {
  quoteWithTestLenders: 'Request three test lender quotes & close',
  publishDecision: 'Publish signed decision',
  closeQuotes: 'Close quotes',
  settleInvoice: 'Verify winner & settle',
  finishRepayment: 'Verify repayment',
  releasePledge: 'Waive repayment & release',
  expireInvoice: 'Expire & refund',
};

const readable = {
  amount: 'Invoice', fee: 'Winning fee', limit: 'Maximum fee', advance: 'Advance', escrowed: 'Escrowed',
  myFee: 'Your fee', returned: 'Returned', usd: 'Balance',
};

function decrypted(data) {
  const entries = Object.entries(data).filter(([k]) => k !== 'role');
  if (!entries.length) return note('No readable fields yet for this wallet.');
  return h('dl', {}, entries.map(([key, value]) => {
    if (key === 'reason') return fact('Decision', ['Match', 'Invoice mismatch', 'Already pledged'][Number(value)]);
    return fact(readable[key], `${exactAmount(value)} cUSDCMock`);
  }));
}

const DESK_ROLES = [
  ['supplier', 'Supplier'],
  ['customer', 'Customer'],
  ['lender', 'Lender'],
  ['auditor', 'Auditor'],
];

const ROLE_VIEWS = {
  customer: {
    title: 'Customer desk',
    lead: 'Confirm an invoice from your own books or repay the winning lender after settlement. Amounts stay encrypted with Zama FHE.',
    cta: 'Open invoice to confirm or repay',
    steps: [
      '1. Enter the onchain invoice ID shared by your supplier.',
      '2. Encrypt the matching supplier name, reference, and amount from your books.',
      '3. Once funded, authorize BlindFill for 24h and repay the face value to release the pledge.',
    ],
  },
  lender: {
    title: 'Lender desk',
    lead: 'Submit one sealed fee on an invoice that invited your wallet. Losing quotes are never revealed.',
    cta: 'Open invoice to quote',
    steps: [
      '1. Claim 1M cUSDCMock test tokens and authorize BlindFill for 24h below (or in Dashboard).',
      '2. Enter the onchain invoice ID you were invited to quote on.',
      '3. Decrypt the accepted invoice amount and post your encrypted fee before the 15-minute window closes.',
    ],
  },
  auditor: {
    title: 'Auditor desk',
    lead: 'Read the settled invoice amount, winning fee, and supplier advance after the supplier grants your wallet permanent audit access.',
    cta: 'Open invoice to audit',
    steps: [
      '1. Ask the supplier to grant your wallet address audit access on a funded invoice.',
      '2. Enter that invoice ID below and click Decrypt my fields.',
      '3. Losing lender quotes remain encrypted and unreadable even to an auditor.',
    ],
  },
};

export function initDesk(root, wallet, load = loadAdapter) {
  let generation = 0;
  let visible = false;
  let selected = null;
  let selectedRole = 'supplier';
  let last = null;
  let customerCopy = null;
  let latestRecords = [];
  const recordFor = (invoiceId) => [...latestRecords, ...(evidence.records ?? [])].find((r) => String(r.invoiceId) === String(invoiceId)) ?? null;
  const reset = () => {
    last = null;
    customerCopy = null;
    if (visible) showLive(selected, { role: selectedRole });
  };
  wallet.subscribe(reset);

  async function showLive(id = null, { role = null } = {}) {
    visible = true;
    selected = id;
    if (role && DESK_ROLES.some(([key]) => key === role)) selectedRole = role;
    if (customerCopy?.id !== id) customerCopy = null;
    const epoch = ++generation;
    const address = wallet.state.address;
    const current = () => visible && generation === epoch && wallet.state.address === address;
    const message = h('div', { role: 'status', class: 'desk-message' });
    const content = h('div', { class: 'desk-body' });
    const roleBar = h('div', { class: 'desk-rolebar', role: 'tablist', 'aria-label': 'Live desk role' },
      DESK_ROLES.map(([key, label]) => h('button', {
        class: 'desk-role-tab',
        type: 'button',
        role: 'tab',
        'data-desk-role': key,
        'aria-selected': String(!id && selectedRole === key),
        onclick() {
          selectedRole = key;
          const target = `#/live/${key}`;
          if (location.hash === target) showLive(null, { role: key });
          else location.hash = target;
        },
        text: label,
      })));
    const lookup = h('form', { class: 'desk-row', onsubmit(e) {
      e.preventDefault();
      const next = lookup.elements.invoice.value.trim();
      if (!/^[1-9]\d{0,17}$/.test(next)) return void (message.textContent = 'Enter a positive numeric invoice ID.');
      if (id === next) showLive(next);
      else location.hash = `#/live/${next}`;
    } }, field('Onchain invoice ID', 'invoice', id ?? '', '1'), h('button', { class: 'desk-btn', text: 'Look up' }),
    id && h('a', { href: `#/live/${selectedRole}`, text: 'Back to role desk →' }));
    root.replaceChildren(roleBar, lookup, message, content);
    if (last?.id === id) message.append('Confirmed · ', txLink(last.hash));
    last = null;
    let chain;
    let busy = false;
    const run = async (fn, privateResult = false) => {
      if (busy || !current()) return;
      busy = true;
      const controls = root.querySelectorAll('button,input,select');
      controls.forEach((node) => { node.disabled = true; });
      const onStatus = (text) => { if (current()) message.textContent = text; };
      onStatus('Waiting for your wallet…');
      message.scrollIntoView({ block: 'nearest' });
      try {
        const result = await fn({ viewCurrent: current, onStatus });
        if (!current()) return;
        if (privateResult) {
          message.replaceChildren(decrypted(result), button('Hide', () => message.replaceChildren()));
          return;
        }
        last = { id: result.invoiceId ?? id, hash: result.hash };
        if (result.invoiceId) location.hash = `#/live/${result.invoiceId}`;
        else await showLive(id);
      } catch (error) {
        if (!current()) return;
        if (isModuleLoadError(error)) {
          message.replaceChildren(...reloadPrompt());
        } else if (chain.canRenewAccess?.(error)) {
          message.replaceChildren('MetaMask needs permission to use this account on BSC testnet. ',
            button('Renew wallet access', async () => {
              if (!current() || busy) return;
              busy = true;
              onStatus('Approve account access in MetaMask. No transaction will be sent.');
              try {
                await chain.renewAccess(current);
                onStatus('Access renewed. Review your details and try the action again.');
              } catch (e) {
                onStatus(chain.errorMessage(e));
              } finally {
                busy = false;
              }
            }));
        } else onStatus(chain.errorMessage(error));
      } finally {
        busy = false;
        controls.forEach((node) => { node.disabled = false; });
      }
    };
    const form = (title, fields, send) => h('form', { onsubmit(e) {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(e.currentTarget));
      run((opts) => send(data, opts));
    } }, fields, h('button', { class: 'desk-btn solid', text: title }));

    function invoiceFields(values) {
      return [field('Supplier legal name', 'supplierName', values?.supplierName, 'Name on the invoice'),
        field('Invoice reference', 'number', values?.number, 'INV-2041'),
        field('Amount · cUSDCMock', 'amount', values?.amount, '25000')];
    }

    function create() {
      const demo = chain.testParties();
      const customerInput = field('Customer wallet', 'customer', '', '0x…');
      const lenderInputs = [1, 2, 3].map((i) => field(`Invite lender ${i}`, `lender${i}`, '', '0x…'));
      let panelIndex = 0;
      const fillButton = h('button', {
        class: 'desk-btn',
        type: 'button',
        onclick() {
          const panelAddresses = demo.panels[panelIndex] ?? demo.panels[0] ?? [];
          customerInput.querySelector('input').value = demo.customer;
          lenderInputs.forEach((wrap, i) => { wrap.querySelector('input').value = panelAddresses[i] ?? ''; });
          panelIndex = (panelIndex + 1) % Math.max(1, demo.panels.length);
          fillButton.textContent = panelIndex === 1 ? 'Use alternate test lenders' : 'Use test counterparties';
        },
        text: 'Use test counterparties',
      });
      const helper = row(
        note('Enter your customer and three lender wallet addresses, or'),
        fillButton,
      );
      return panel('Fund an invoice · Supplier',
        note('Your browser encrypts the reference, amount and fee limit. Addresses stay public. Quotes are open for 15 minutes.'),
        form('Encrypt & submit', [helper, customerInput, ...lenderInputs,
          ...invoiceFields(),
          field('Maximum fee · cUSDCMock', 'maxFee', '', '650')],
          async (data, opts) => {
            const amount = units(data.amount);
            const maxFee = units(data.maxFee, { allowZero: true });
            if (maxFee >= amount) throw new Error('Use a fee below the invoice amount.');
            const customer = String(data.customer ?? '').trim();
            const lenders = [data.lender1, data.lender2, data.lender3].map((a) => String(a ?? '').trim());
            const usingTestCustomer = customer.toLowerCase() === demo.customer.toLowerCase();
            if (usingTestCustomer && amount > 1000000n * chain.UNIT) throw new Error('Test counterparty invoices are limited to 1,000,000 cUSDCMock.');
            const result = await chain.submitInvoice({ ...data, amount, maxFee, customer, lenders }, opts);
            if (current() && usingTestCustomer) {
              customerCopy = { id: result.invoiceId, supplierName: data.supplierName, number: data.number, amount: data.amount };
            }
            return result;
          }));
    }

    function roleView(roleKey) {
      const cfg = ROLE_VIEWS[roleKey];
      const jump = h('form', { class: 'desk-row', onsubmit(e) {
        e.preventDefault();
        const next = jump.elements.invoice.value.trim();
        if (!/^[1-9]\d{0,17}$/.test(next)) return void (message.textContent = 'Enter a positive numeric invoice ID.');
        location.hash = `#/live/${next}`;
      } }, field('Invoice ID', 'invoice', '', 'e.g. 11'), h('button', { class: 'desk-btn solid', text: cfg.cta }));
      return panel(cfg.title,
        note(cfg.lead),
        h('ol', {}, cfg.steps.map((step) => h('li', {}, step))),
        jump,
        row(h('a', { href: '#/live/1', text: 'Inspect invoice #1 (funded & audited) →' }),
          h('a', { href: '#/live/11', text: 'Inspect invoice #11 (separate wallets) →' })));
    }

    function action(v, key) {
      switch (key) {
        case 'confirm':
          return form('Encrypt customer copy', [note(v.testCustomer ? 'This customer is a test counterparty, so your wallet enters its books. A different amount or reference is refused as a mismatch.' : 'Use your own books. Never copy an unverified claim.'), ...invoiceFields(v.testCustomer && customerCopy)],
            (data, opts) => chain.confirmInvoice(id, { ...data, amount: units(data.amount), demo: v.testCustomer }, opts));
        case 'quote':
          return form('Encrypt fee & prefund', [note('Decrypt the invoice amount and check your balance first. You can quote only once. Without enough cUSDCMock to cover the full amount, your quote cannot win. Funded quotes lock the amount until settlement or expiry.'), field('Fee · cUSDCMock', 'fee')],
            (data, opts) => chain.quoteFee(id, units(data.fee, { allowZero: true }), opts));
        case 'audit':
          return form('Grant permanent access', [note('The auditor can decrypt this invoice’s amount, winning fee and advance. This cannot be undone.'), field('Auditor wallet', 'auditor', '', '0x…')],
            (data, opts) => chain.addAuditor(id, data.auditor, opts));
        case 'repay':
          return button(v.testCustomer ? 'Repay from test customer' : 'Repay in full', () => run((opts) => chain.repayInvoice(id, { demo: v.testCustomer }, opts)), true);
        default:
          return button(labels[key], () => {
            if (key === 'releasePledge' && !confirm('Release this pledge without proof of payment? Repayment through BlindFill will no longer be possible.')) return;
            run((opts) => chain[key](id, opts));
          }, true);
      }
    }

    async function inspect() {
      const v = await chain.readInvoice(id);
      if (!current()) return;
      if (!v) return content.append(panel('Invoice not found', note('Check the ID or wait for your transaction to be indexed.')));
      if (v.stage !== 'Submitted') customerCopy = null;
      const actions = address ? availableActions(v) : [];
      const record = recordFor(id);
      const proof = record ? createVerifyControl(record, load) : null;
      content.prepend(panel(`Invoice #${id} · ${v.stage}`,
        note(`Viewing as ${v.role} · ${v.quotes}/3 quotes${v.winner ? ` · Lender ${v.winner} won` : ''}`),
        v.stage === 'Quoting' && note(`Deadline: ${new Date(v.quoteDeadline * 1000).toLocaleString()}`),
        h('dl', {}, fact('Supplier', addrLink(v.supplier)), fact('Customer', addrLink(v.customer)),
          v.lenders.map((a, i) => fact(`Lender ${i + 1}${v.quotedAt[i] ? ' · quoted' : ''}`, addrLink(a)))),
        row(button('Refresh', () => showLive(id)), v.role !== 'observer' && button('Decrypt my fields', () => run(() => chain.readMyView(id), true)), proof?.button),
        proof?.verdict,
        actions.map((key) => action(v, key))));
    }

    content.append(note('Loading BSC testnet…'));
    try {
      chain = await load();
      if (!current()) return;
      content.replaceChildren();
      if (!address) {
        if (!id && selectedRole !== 'supplier') {
          content.append(roleView(selectedRole));
        }
        content.append(panel(selectedRole === 'supplier' ? 'Supplier desk · Connect a wallet to submit an invoice' : 'Connect a wallet to sign transactions',
          h('p', {}, 'Use a BSC testnet wallet with tBNB for gas (', h('a', { href: FAUCET, target: '_blank', rel: 'noopener noreferrer', text: 'get some free ↗' }), '). Choose your role above — Supplier submits invoices, Customer confirms or repays, Lender posts sealed fees, Auditor decrypts granted invoices.'),
          h('ol', {},
            h('li', {}, '1. Connect your wallet and claim cUSDCMock test tokens in Dashboard if you are quoting or repaying.'),
            h('li', {}, '2. As Supplier, encrypt and submit an invoice; as Customer, Lender, or Auditor, open an invoice ID.'),
            h('li', {}, '3. BlindFill matches books, selects the lowest sealed fee, and settles confidentially onchain.')),
          row(button('Connect wallet', () => wallet.connect(), true), h('a', { href: '#/dashboard', text: 'Open Dashboard →' }))));
        if (!id) content.append(panel('Inspect a verified invoice',
          note('Look up any public invoice by ID, or open one with published receipts. No signature needed.'),
          h('ol', {}, evidence.records.map(({ invoiceId, flow, winner }) => h('li', {},
            h('a', { href: `#/live/${invoiceId}`, text: `#${invoiceId} · ${exampleNames[flow]} →` }),
            h('p', { 'data-verdict': winner ? 'funded' : 'refused', text: winner ? 'Funded and repaid' : 'Refused' }))))));
      }
      if (id) {
        const pending = panel(`Invoice #${id}`, note('Reading the public record from BSC testnet…'));
        content.prepend(pending);
        await inspect();
        pending.remove();
      }
      else if (address) content.append(selectedRole === 'supplier' ? create() : roleView(selectedRole));
      if (!current() || !address) return;
      content.append(panel('Your wallet', row(addrLink(address), button('Disconnect', () => wallet.disconnect())),
        note('Only independent lenders and customers need tokens and operator access. Authorizing lets BlindFill transfer cUSDCMock for 24 hours.'),
        row(button('Decrypt balance', () => run(async () => ({ usd: await chain.readMyBalance() }), true)),
          button('Claim 1M test tokens', () => run(chain.claimUsdc)),
          button('Authorize for 24h', () => run(chain.authorize)),
          button('Revoke', () => run(chain.revoke)))));
    } catch (error) {
      if (!current()) return;
      if (isModuleLoadError(error)) content.replaceChildren(...reloadPrompt());
      else content.replaceChildren(note(chain?.errorMessage(error) ?? 'Could not load the wallet adapter.'), button('Retry', () => showLive(id)));
    }
  }

  return {
    showLive,
    setRecords(records) { latestRecords = Array.isArray(records) ? records : []; },
    hideLive() { visible = false; generation++; customerCopy = null; last = null; root.replaceChildren(); },
    revealLive() { root.scrollIntoView(); },
  };
}
