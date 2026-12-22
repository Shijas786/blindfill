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
  if (v.stage === 'Submitted' && (v.role === 'customer' || (v.demoCustomer && v.role === 'supplier'))) list.push('confirm');
  if (v.stage === 'Checking') list.push('publishDecision');
  if (v.stage === 'Quoting') {
    if (v.quotes === 3 || v.chainTime >= v.quoteDeadline) list.push('closeQuotes');
    else if (v.demoLenders && !v.quotes) list.push('quoteWithDemoLenders');
    else if (v.slot && !v.quotedAt[v.slot - 1]) list.push('quote');
  }
  if (v.stage === 'Closed') list.push('settleInvoice');
  if (v.stage === 'Funded') {
    if (v.role === 'customer' || v.demoCustomer) list.push('repay');
    if (v.slot === v.winner) list.push('releasePledge');
  }
  if (v.stage === 'Repaying') list.push('finishRepayment');
  if (['Checking', 'Closed'].includes(v.stage) && v.chainTime >= v.pendingSince + 86400) list.push('expireInvoice');
  if (v.role === 'supplier' && v.winner) list.push('audit');
  return list;
}

const labels = {
  quoteWithDemoLenders: 'Request three demo quotes & close',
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

export function initDesk(root, wallet, load = loadAdapter) {
  let generation = 0;
  let visible = false;
  let selected = null;
  let last = null;
  let demoCopy = null;
  let latestRecords = [];
  const recordFor = (invoiceId) => [...latestRecords, ...(evidence.records ?? [])].find((r) => String(r.invoiceId) === String(invoiceId)) ?? null;
  const reset = () => {
    last = null;
    demoCopy = null;
    if (visible) showLive(selected);
  };
  wallet.subscribe(reset);

  async function showLive(id = null) {
    visible = true;
    selected = id;
    if (demoCopy?.id !== id) demoCopy = null;
    const epoch = ++generation;
    const address = wallet.state.address;
    const current = () => visible && generation === epoch && wallet.state.address === address;
    const message = h('div', { role: 'status', class: 'desk-message' });
    const content = h('div', { class: 'desk-body' });
    const lookup = h('form', { class: 'desk-row', onsubmit(e) {
      e.preventDefault();
      const next = lookup.elements.invoice.value.trim();
      if (!/^[1-9]\d{0,17}$/.test(next)) return void (message.textContent = 'Enter a positive numeric invoice ID.');
      if (id === next) showLive(next);
      else location.hash = `#/live/${next}`;
    } }, field('Onchain invoice ID', 'invoice', id ?? '', '1'), h('button', { class: 'desk-btn', text: 'Look up' }),
    id && h('a', { href: '#/live', text: 'New invoice →' }));
    root.replaceChildren(lookup, message, content);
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
      return [field('Supplier legal name', 'supplierName', values?.supplierName),
        field('Invoice reference', 'number', values?.number),
        field('Amount · cUSDCMock', 'amount', values?.amount)];
    }

    function create() {
      const demo = chain.demoParties();
      const fields = h('div');
      const mode = h('select', { name: 'panel', onchange: render },
        h('option', { value: '0', text: 'One wallet · Demo panel A' }),
        h('option', { value: '1', text: 'One wallet · Demo panel B' }),
        h('option', { value: 'custom', text: 'Independent wallets' }));
      function render() {
        const custom = mode.value === 'custom';
        fields.replaceChildren(...(custom
          ? ['customer', 'lender1', 'lender2', 'lender3'].map((name, i) => field(i ? `Lender ${i}` : 'Customer', name, '', '0x…'))
          : [note('You control the demo customer’s books. The customer and three lenders are contracts, not people. We’ll prefill the customer copy in this tab only.')]));
      }
      render();
      return panel('Fund an invoice',
        note('Your browser encrypts the reference, amount and fee limit. Addresses stay public. Quotes are open for 15 minutes.'),
        form('Encrypt & submit', [h('label', {}, 'Counterparties', mode), fields,
          ...invoiceFields({ supplierName: 'Brightside Furniture', number: `INV-${crypto.randomUUID().slice(0, 8)}`, amount: '25000' }),
          field('Maximum fee · cUSDCMock', 'maxFee', '650')],
          async (data, opts) => {
            const amount = units(data.amount);
            const maxFee = units(data.maxFee, { allowZero: true });
            if (maxFee >= amount) throw new Error('Use a fee below the invoice amount.');
            const custom = data.panel === 'custom';
            if (!custom && amount > 1000000n * chain.UNIT) throw new Error('Demo invoices are limited to 1,000,000 cUSDCMock.');
            const customer = custom ? data.customer : demo.customer;
            const lenders = custom ? [data.lender1, data.lender2, data.lender3] : demo.panels[Number(data.panel)];
            const result = await chain.submitInvoice({ ...data, amount, maxFee, customer, lenders }, opts);
            if (current() && !custom) {
              demoCopy = { id: result.invoiceId, supplierName: data.supplierName, number: data.number, amount: data.amount };
            }
            return result;
          }));
    }

    function action(v, key) {
      switch (key) {
        case 'confirm':
          return form('Encrypt customer copy', [note(v.demoCustomer ? 'Demo only: check or change the customer’s copy. Try a smaller amount to refuse an inflated claim.' : 'Use your own books. Never copy an unverified claim.'), ...invoiceFields(v.demoCustomer && demoCopy)],
            (data, opts) => chain.confirmInvoice(id, { ...data, amount: units(data.amount), demo: v.demoCustomer }, opts));
        case 'quote':
          return form('Encrypt fee & prefund', [note('Decrypt the invoice amount and check your balance first. You can quote only once. Without enough cUSDCMock to cover the full amount, your quote cannot win. Funded quotes lock the amount until settlement or expiry.'), field('Fee · cUSDCMock', 'fee')],
            (data, opts) => chain.quoteFee(id, units(data.fee, { allowZero: true }), opts));
        case 'audit':
          return form('Grant permanent access', [note('The auditor can decrypt this invoice’s amount, winning fee and advance. This cannot be undone.'), field('Auditor wallet', 'auditor', '', '0x…')],
            (data, opts) => chain.addAuditor(id, data.auditor, opts));
        case 'repay':
          return button(v.demoCustomer ? 'Repay with demo customer' : 'Repay in full', () => run((opts) => chain.repayInvoice(id, { demo: v.demoCustomer }, opts)), true);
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
      if (v.stage !== 'Submitted') demoCopy = null;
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
        content.append(panel('Try it with one wallet',
          h('p', {}, 'Use a test wallet with tBNB for gas (', h('a', { href: FAUCET, target: '_blank', rel: 'noopener noreferrer', text: 'get some free ↗' }), '). Your browser encrypts the invoice. The demo customer and three lenders are contracts, not independent businesses.'),
          h('ol', {},
            h('li', {}, '1. Submit a fictional invoice to demo panel A.'),
            h('li', {}, '2. Check the customer copy, then request three sealed fees.'),
            h('li', {}, '3. Settle the cheapest eligible offer, repay and release the pledge.')),
          row(button('Connect wallet', () => wallet.connect(), true), h('a', { href: '#/demo', text: 'Run without a wallet →' }))));
        if (!id) content.append(panel('Inspect a recorded invoice',
          note('Look up a public invoice by ID or open an example. No signature needed.'),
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
      else if (address) content.append(create());
      if (!current() || !address) return;
      content.append(panel('Your test wallet', row(addrLink(address), button('Disconnect', () => wallet.disconnect())),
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
    hideLive() { visible = false; generation++; demoCopy = null; last = null; root.replaceChildren(); },
    revealLive() { root.scrollIntoView(); },
  };
}
