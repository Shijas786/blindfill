import { $, h } from './dom.js';
import { parsePrice, formatUsd, formatMeur, pad } from './money.js';
import {
  loadAdapter, normalizeRecord, normalizeDeployment, normalizeVerification, classifyError, withTimeout,
  explorerTxUrl, explorerAddressUrl, shortHex, isAddress, isTxHash, BSC_TESTNET_CHAIN_ID,
} from './evidence.js';
import { EMPTY_ART } from './art.js';

const DAY_SECONDS = 86_400;
/** Best-effort local clock in unix seconds. The chain's block time decides what actually succeeds. */
const localNow = () => Math.floor(Date.now() / 1000);

const fmtTime = (ms) => (ms ? new Date(ms).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '\u2014');

function txLink(hash, label) {
  const url = explorerTxUrl(hash, BSC_TESTNET_CHAIN_ID);
  if (!url) return h('span', { class: 'unlinked', text: hash ? 'Unvalidated hash, not linked' : 'Missing' });
  return h('a', { class: 'hash', href: url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `${label ?? 'Transaction'} ${hash} on BscScan testnet (opens in a new tab)` },
    h('span', { text: shortHex(hash, 8, 6) }), h('span', { class: 'ext', 'aria-hidden': 'true', text: '\u2197' }));
}

function addrLink(address, label) {
  const url = explorerAddressUrl(address, BSC_TESTNET_CHAIN_ID);
  if (!url) return h('span', { class: 'unlinked', text: '\u2014' });
  return h('a', { class: 'hash', href: url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `${label ?? 'Address'} ${address} on BscScan testnet (opens in a new tab)` },
    h('span', { text: shortHex(address, 6, 4) }), h('span', { class: 'ext', 'aria-hidden': 'true', text: '\u2197' }));
}

const fact = (k, v) => h('div', { class: 'ev-fact' }, h('dt', { text: k }), h('dd', {}, v));

/** Adapter values are bigint cents. */
const cents = (v) => (v == null ? null : Number(v));

export function initReceipts(wallet) {
  const root = $('#evidence-root');
  const statusEl = $('#adapter-status');
  const retryBtn = $('#evidence-retry');
  const deployRoot = $('#deploy-root');
  const liveRoot = $('#live-root');
  let mod = null;
  let started = false;
  let busy = false;
  let liveBody = null;
  let liveAddress = null;
  let wantLive = false;

  function setStatus(state, text) {
    statusEl.dataset.state = state;
    statusEl.replaceChildren(h('i', { 'aria-hidden': 'true' }), h('span', { text }));
  }

  function skeleton() {
    return h('ul', { class: 'ev-list is-loading', 'aria-hidden': 'true' }, [0, 1].map(() => h('li', { class: 'ev-card skeleton' }, h('span'), h('span'), h('span'))));
  }

  function notice({ title, message, detail, kind }) {
    return h('div', { class: `empty-state is-${kind}` },
      h('div', { class: 'empty-art-wrap' }),
      h('div', {},
        h('h2', { class: 'empty-title', text: title }),
        h('p', { text: message }),
        detail ? h('details', { class: 'tech' }, h('summary', { text: 'Technical detail' }), h('code', { text: detail })) : null,
        h('button', { class: 'btn', type: 'button', onclick: () => refresh() }, 'Try again'),
      ));
  }

  function withArt(node) {
    const slot = node.querySelector('.empty-art-wrap');
    if (slot) slot.innerHTML = EMPTY_ART;
    return node;
  }

  async function refresh() {
    if (busy) return;
    busy = true;
    retryBtn.disabled = true;
    root.setAttribute('aria-busy', 'true');
    setStatus('loading', 'Reading public evidence from the chain adapter\u2026');
    root.replaceChildren(skeleton());
    try {
      if (!mod) {
        try {
          mod = await withTimeout(loadAdapter(), 30000, 'Loading the chain adapter');
        } catch (err) {
          const c = classifyError(err);
          const info = c.kind === 'unknown' || c.kind === 'network'
            ? { ...c, kind: 'missing', title: 'Chain adapter unavailable', message: 'The onchain module could not be loaded. Practice still works. Reload the page to try again.' }
            : c;
          setStatus('error', info.title);
          root.replaceChildren(withArt(notice(info)));
          deployRoot.replaceChildren();
          liveRoot.replaceChildren();
          return;
        }
      }
      renderDeployment();
      renderLive();
      let raw;
      try {
        raw = await withTimeout(Promise.resolve().then(() => mod.getEvidence()), 20000, 'Reading evidence');
      } catch (err) {
        const c = classifyError(err);
        setStatus('error', c.title);
        root.replaceChildren(withArt(notice(c)));
        return;
      }
      const records = (Array.isArray(raw) ? raw : []).map(normalizeRecord);
      const deployed = Boolean(safeDeployment());
      if (!records.length) {
        setStatus(deployed ? 'empty' : 'idle', deployed ? 'Deployed. No settled orders published yet.' : 'Not deployed yet. No onchain receipts exist.');
        root.replaceChildren(withArt(notice(deployed
          ? { kind: 'empty', title: 'No settled orders yet', message: 'The contracts are live on BSC testnet, but no order has been settled and published. Each settled order appears here with its transactions.' }
          : { kind: 'not-deployed', title: 'Contracts not deployed yet', message: 'There is no published BlindFill deployment on BSC testnet yet, so there is nothing to show. This page will list real transactions once they exist. It never shows practice results.' })));
        return;
      }
      setStatus('ready', `${records.length} settled order${records.length === 1 ? '' : 's'} on BSC testnet`);
      root.replaceChildren(h('ol', { class: 'ev-list' }, records.map(renderRecord)));
    } finally {
      busy = false;
      retryBtn.disabled = false;
      root.setAttribute('aria-busy', 'false');
      revealIfWanted();
    }
  }

  function safeDeployment() {
    try {
      return typeof mod?.getDeployment === 'function' ? normalizeDeployment(mod.getDeployment()) : null;
    } catch {
      return null;
    }
  }

  function renderDeployment() {
    const d = safeDeployment();
    if (!d) { deployRoot.replaceChildren(); return; }
    deployRoot.replaceChildren(h('section', { class: 'deploy', 'aria-labelledby': 'deploy-title' },
      h('h2', { id: 'deploy-title', class: 'micro', text: 'Published deployment' }),
      h('dl', { class: 'deploy-grid' },
        d.contracts.map((c) => fact(c.name, h('span', { class: 'pair' }, addrLink(c.address, c.name), c.tx ? txLink(c.tx, `${c.name} deployment`) : null))),
        fact('Deployer', addrLink(d.deployer, 'Deployer')),
        fact('Block', h('span', { class: 'mono', text: d.block ?? '\u2014' })),
        fact('Runtime hash', h('span', { class: 'mono', title: d.runtimeHash ?? '', text: d.runtimeHash ? shortHex(d.runtimeHash, 10, 8) : '\u2014' })),
        d.compiler ? fact('Compiler', h('span', { class: 'mono', text: d.compiler })) : null,
      )));
  }

  function renderRecord(rec) {
    const out = h('div', { class: 'verify-out', role: 'status' });
    const btn = h('button', { class: 'btn', type: 'button' }, 'Verify against chain');
    btn.addEventListener('click', async () => {
      if (typeof mod?.verifyEvidence !== 'function') {
        out.dataset.state = 'unknown';
        out.replaceChildren(h('p', { text: 'This adapter does not expose verifyEvidence().' }));
        return;
      }
      btn.disabled = true;
      btn.textContent = 'Verifying\u2026';
      out.dataset.state = 'loading';
      out.replaceChildren(h('p', { text: 'Re-reading the contract, transactions and Zama KMS signatures from BSC testnet\u2026' }));
      let v;
      try {
        v = normalizeVerification(await withTimeout(mod.verifyEvidence(rec.raw), 90000, 'Verification'));
      } catch (err) {
        const c = classifyError(err);
        v = { state: 'unknown', message: `${c.title}. ${c.message}`, checks: [] };
      }
      out.dataset.state = v.state;
      out.replaceChildren(
        h('p', { class: 'verdict' }, h('b', { text: v.state === 'verified' ? 'Verified' : v.state === 'failed' ? 'Failed' : 'Not confirmed' }), ` ${v.message}`),
        v.checks.length ? h('ul', { class: 'checks' }, v.checks.map((c) => h('li', { class: c.ok === true ? 'ok' : c.ok === false ? 'bad' : '' },
          h('span', { class: 'ck', 'aria-hidden': 'true', text: c.ok === true ? '\u2713' : c.ok === false ? '\u00D7' : '\u2013' }),
          h('span', { class: 'sr-only', text: c.ok === true ? 'Passed: ' : c.ok === false ? 'Failed: ' : 'Not run: ' }), c.label))) : null,
      );
      btn.disabled = false;
      btn.textContent = 'Verify again';
    });

    const outcome = rec.outcome === 'filled' ? `Filled \u00B7 slot ${pad(rec.winner, 2)}` : rec.outcome === 'no-fill' ? 'No fill' : 'Unknown outcome';
    return h('li', { class: `ev-card is-${rec.outcome}` },
      h('header', { class: 'ev-head' },
        h('span', { class: 'micro', text: `Order ${rec.orderId ?? '?'}${rec.scenario ? ` \u00B7 ${rec.scenario}` : ''}` }),
        h('span', { class: 'ev-outcome', text: outcome })),
      h('p', { class: 'ev-title', text: rec.outcome === 'filled' ? `Slot ${pad(rec.winner, 2)} filled 100 EURC. Price and payouts stay encrypted.` : rec.outcome === 'no-fill' ? 'No quote cleared the encrypted cap. Every escrow was refunded.' : 'Record could not be fully read.' }),
      rec.problems.length ? h('p', { class: 'ev-warn', text: rec.problems.join('. ') }) : null,
      h('ol', { class: 'ev-steps', 'aria-label': 'Transactions' }, rec.steps.map((s) => h('li', {},
        h('span', { class: 's-dot', 'aria-hidden': 'true' }),
        h('span', { class: 's-label' }, h('b', { text: s.label }), h('small', { text: s.detail })),
        txLink(s.hash, s.label)))),
      h('dl', { class: 'ev-facts' },
        fact('Contract', addrLink(rec.contract, 'Contract')),
        fact('Requester', addrLink(rec.merchant, 'Requester')),
        rec.dealers.map((a, i) => fact(`Dealer ${pad(i + 1, 2)}${rec.absentSlots.includes(i + 1) ? ' \u00B7 no bid' : ''}`, addrLink(a, `Dealer ${i + 1}`))),
        fact('Opened', h('span', { class: 'mono', text: fmtTime(rec.openedAt) })),
        fact('Settled', h('span', { class: 'mono', text: `${fmtTime(rec.settledAt)}${rec.settledBlock ? ` \u00B7 block ${rec.settledBlock}` : ''}` })),
      ),
      h('p', { class: 'ev-private' }, h('b', { text: 'Not in this record: ' }), 'the cap, every ask, the fill price and every payout. They exist only as ciphertext handles.'),
      h('div', { class: 'ev-verify' }, btn, out),
    );
  }

  // ------------------------------------------------------------- live wallet desk

  function renderLive() {
    liveBody = null;
    liveRoot.replaceChildren();
    if (!mod || typeof mod.connectWallet !== 'function') return;
    const deployed = Boolean(safeDeployment());
    const hasWallet = wallet ? wallet.available() : typeof mod.hasInjectedWallet === 'function' && mod.hasInjectedWallet();
    const panel = h('section', { class: 'live', 'aria-labelledby': 'live-title' });
    const head = h('div', { class: 'live-head' },
      h('div', {},
        h('p', { class: 'micro', text: 'Live desk \u00B7 real testnet transactions' }),
        h('h2', { id: 'live-title', class: 'live-title', tabindex: '-1', text: 'Quote for real, with your own wallet' }),
        h('p', { class: 'live-lede', text: 'Reading public evidence and looking up orders is free and needs no signature. Claiming, authorizing, revoking, opening, bidding, closing, settling and expiring are state changes: each one is a BSC testnet transaction your wallet signs and pays a small fee for in tBNB (testnet BNB, no real value). Decrypting your balances or receipts is different: it asks for a private signature only, sends no transaction and costs no tBNB. Prices are encrypted locally with the Zama SDK before they leave the page.' })));
    panel.append(head);
    if (!deployed) {
      panel.append(h('p', { class: 'live-note', text: 'Live actions unlock once the BlindFill contracts are deployed and published. Nothing here can be signed yet.' }));
      liveRoot.append(panel);
      return;
    }
    const body = h('div', { class: 'live-body' });
    panel.append(body);
    liveRoot.append(panel);
    if (!hasWallet) {
      const log = h('ol', { class: 'live-log', 'aria-live': 'polite' });
      body.append(
        h('p', { class: 'live-note', text: 'No browser wallet detected. Install or enable an EVM wallet to quote onchain. Looking up an order and the public evidence above work without one.' }),
        h('div', { class: 'live-grid' }, orderCard(log)),
        log,
      );
      return;
    }
    liveBody = body;
    renderConnect(body);
  }

  /** Scrolls to the live desk once it is on screen; used by the header wallet button. */
  function revealIfWanted() {
    if (!wantLive || busy || !liveRoot.firstChild) return;
    wantLive = false;
    setTimeout(() => {
      const title = liveRoot.querySelector('.live-title');
      if (!title) return;
      liveRoot.scrollIntoView({ block: 'start' });
      title.focus({ preventScroll: true });
    }, 60);
  }

  wallet?.subscribe((s) => {
    const address = s.status === 'connected' ? s.address : null;
    if (liveBody && address !== liveAddress) renderConnect(liveBody);
  });

  function logLine(log, text, hash) {
    log.append(h('li', {}, h('span', { text }), hash && isTxHash(hash) ? txLink(hash, text) : null));
  }

  const isConnected = () => Boolean(typeof mod?.connectedAddress === 'function' && mod.connectedAddress());

  async function act(button, log, label, fn, { busyText = 'Waiting for wallet\u2026', needsWallet = true } = {}) {
    if (needsWallet && !isConnected()) {
      log.append(h('li', { class: 'bad', text: `${label} failed: Connect a wallet first.` }));
      return null;
    }
    button.disabled = true;
    const original = button.textContent;
    button.textContent = busyText;
    try {
      const res = await fn((s) => logLine(log, String(s).slice(0, 200)));
      logLine(log, `${label}: done`, res?.hash);
      return res;
    } catch (err) {
      const msg = typeof mod.errorMessage === 'function' ? mod.errorMessage(err) : String(err?.message ?? err);
      log.append(h('li', { class: 'bad', text: `${label} failed: ${msg}` }));
      return null;
    } finally {
      button.disabled = false;
      button.textContent = original;
    }
  }

  function renderConnect(body) {
    const log = h('ol', { class: 'live-log', 'aria-live': 'polite' });
    const address = typeof mod.connectedAddress === 'function' ? mod.connectedAddress() : null;
    liveAddress = address;
    body.replaceChildren();
    if (!address) {
      const btn = h('button', { class: 'btn btn-primary', type: 'button' }, 'Connect wallet');
      btn.addEventListener('click', async () => {
        if (!wallet) {
          const res = await act(btn, log, 'Connect', () => mod.connectWallet(), { needsWallet: false });
          if (res) renderConnect(body);
          return;
        }
        btn.disabled = true;
        btn.textContent = 'Waiting for wallet\u2026';
        const connected = await wallet.connect();
        if (btn.isConnected) {
          btn.disabled = false;
          btn.textContent = 'Connect wallet';
          if (!connected && wallet.state.message) log.append(h('li', { class: 'bad', text: `Connect: ${wallet.state.message}` }));
        }
      });
      const hint = wallet?.usesReown()
        ? 'Opens the WalletConnect modal: scan the QR code, open a mobile wallet, or pick a browser wallet. BSC testnet (chain 97) only.'
        : 'Switches your wallet to BSC testnet (chain 97) if needed.';
      body.append(
        h('div', { class: 'live-row' }, btn, h('p', { class: 'hint', text: hint })),
        h('div', { class: 'live-grid' }, orderCard(log)),
        log,
      );
      return;
    }
    const disconnect = h('button', { class: 'btn btn-ghost', type: 'button' }, 'Disconnect');
    disconnect.addEventListener('click', async () => {
      disconnect.disabled = true;
      if (wallet) await wallet.disconnect();
      else mod.disconnectWallet?.();
      renderConnect(body);
    });
    body.append(
      h('div', { class: 'live-row' }, h('span', { class: 'who' }, h('i', { 'aria-hidden': 'true' }), 'Connected ', addrLink(address, 'Your wallet')), disconnect),
      h('div', { class: 'live-grid' }, fundsCard(log), orderCard(log), openCard(log)),
      h('h3', { class: 'micro', text: 'Activity' }), log,
    );
  }

  function fundsCard(log) {
    const card = h('div', { class: 'live-card' }, h('h3', { text: 'Test funds' }),
      h('p', { class: 'hint', text: 'Test tokens on BSC testnet: EURC and USDC here are labels for demo tokens, not real Circle assets, and have no monetary value. Dealers fund 100.00 EURC per quote; requesters fund their cap in USDC. The faucets are public: anyone can claim, and each claim and its amount are visible on chain. Balances after that are encrypted.' }),
      h('p', { class: 'hint', text: 'Authorizing makes BlindFill an operator of that token for one day; the authorization then expires by itself. Revoke ends it now. Each of these is a transaction paid in tBNB.' }));
    const row = h('div', { class: 'btn-row' });
    const add = (label, fn) => { const b = h('button', { class: 'btn btn-ghost', type: 'button' }, label); b.addEventListener('click', () => act(b, log, label, fn)); row.append(b); };
    if (typeof mod.claimTestFunds === 'function') {
      add('Claim 100.00 EURC', (onStatus) => mod.claimTestFunds('eur', 10000, { onStatus }));
      add('Claim 110.00 USDC', (onStatus) => mod.claimTestFunds('usd', 11000, { onStatus }));
    }
    if (typeof mod.authorize === 'function') {
      add('Authorize EURC', (onStatus) => mod.authorize('eur', { onStatus }));
      add('Authorize USDC', (onStatus) => mod.authorize('usd', { onStatus }));
    }
    if (typeof mod.revoke === 'function') {
      add('Revoke EURC', (onStatus) => mod.revoke('eur', { onStatus }));
      add('Revoke USDC', (onStatus) => mod.revoke('usd', { onStatus }));
    }
    if (typeof mod.readMyBalances === 'function') {
      const b = h('button', { class: 'btn btn-ghost', type: 'button' }, 'Decrypt my balances');
      b.addEventListener('click', () => act(b, log, 'Balances', async () => {
        const r = await mod.readMyBalances();
        logLine(log, `Your balances: ${formatMeur(cents(r.eur))} \u00B7 ${formatUsd(cents(r.usd))} USDC (demo test tokens, decrypted for you only)`);
        return null;
      }));
      row.append(b);
    }
    card.append(row);
    return card;
  }

  function orderCard(log) {
    const id = `order-${Math.random().toString(36).slice(2, 7)}`;
    const input = h('input', { id, inputmode: 'numeric', autocomplete: 'off', placeholder: '1', class: 'field' });
    const lookup = h('button', { class: 'btn', type: 'button' }, 'Look up');
    const view = h('div', { class: 'order-view', 'aria-live': 'polite' });
    const card = h('div', { class: 'live-card' }, h('h3', { text: 'Find an order' }),
      h('div', { class: 'field-row' }, h('label', { for: id, text: 'Order id' }), input, lookup), view);
    if (typeof mod.readOrder !== 'function') { lookup.disabled = true; return card; }
    // Every edit or lookup bumps seq; a response only renders if no newer edit or lookup happened meanwhile.
    let seq = 0;
    let reading = false;
    let queued = false;
    input.addEventListener('input', () => { seq++; queued = false; view.replaceChildren(); });
    const load = async () => {
      const raw = input.value.trim();
      const invalid = !/^\d{1,18}$/.test(raw);
      const orderId = invalid ? null : String(BigInt(raw));
      const missing = () => view.replaceChildren(h('p', { class: 'hint', text: `No order ${orderId} exists. Order ids start at 1.` }));
      if (invalid || orderId === '0') {
        seq++;
        queued = false;
        if (invalid) view.replaceChildren(h('p', { class: 'bad', text: 'Enter a whole-number order id.' }));
        else missing();
        return;
      }
      // One read at a time (Enter bypasses the disabled button); a lookup during a read runs after it.
      if (reading) { queued = true; return; }
      const token = ++seq;
      reading = true;
      lookup.disabled = true;
      const original = lookup.textContent;
      lookup.textContent = 'Reading\u2026';
      let failed = false;
      let o;
      try {
        o = await mod.readOrder(orderId);
      } catch {
        failed = true;
      } finally {
        reading = false;
        lookup.disabled = false;
        lookup.textContent = original;
      }
      const current = token === seq;
      if (queued) {
        queued = false;
        if (!current) { load(); return; }
      }
      if (!current) return;
      if (failed) { view.replaceChildren(h('p', { class: 'bad', text: `Order ${orderId} could not be read right now. Please try again.` })); return; }
      if (o == null) { missing(); return; }
      // An edit after this render bumps seq, so an order action must not reload whatever unsubmitted text is in the field.
      const reload = () => { if (token === seq) load(); };
      renderOrder(view, { ...o, orderId: o.orderId ?? orderId }, log, reload);
    };
    lookup.addEventListener('click', load);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); load(); } });
    return card;
  }

  function renderOrder(view, o, log, reload) {
    const now = localNow();
    const slot = /^dealer[123]$/.test(o.role) ? Number(o.role.slice(-1)) : 0;
    const late = now >= o.bidDeadline;
    const expiresAt = o.closedAt ? o.closedAt + DAY_SECONDS : 0;
    const parts = [
      h('dl', { class: 'ev-facts' },
        fact('Order ID', h('span', { class: 'mono', text: String(o.orderId) })),
        fact('Stage', h('span', { class: 'mono', text: String(o.stage) })),
        fact('Your role', h('span', { class: 'mono', text: String(o.role) })),
        fact('Bids', h('span', { class: 'mono', text: `${o.bids} of 3` })),
        fact('Deadline', h('span', { class: 'mono', text: fmtTime(o.bidDeadline * 1000) })),
        o.winner != null ? fact('Winning slot', h('span', { class: 'mono', text: o.winner ? pad(o.winner, 2) : 'None, no fill' })) : null),
    ];
    const connected = isConnected();
    const row = h('div', { class: 'btn-row' });
    const btn = (label, fn) => { const b = h('button', { class: 'btn btn-ghost', type: 'button' }, label); b.addEventListener('click', async () => { if (await act(b, log, label, fn)) reload(); }); row.append(b); return b; };
    const notes = [];
    if (!connected && ['Open', 'Closed', 'Filled', 'NoFill', 'Expired'].includes(o.stage)) {
      notes.push(o.stage === 'Open' || o.stage === 'Closed'
        ? 'Connect a wallet to bid, close, settle or expire. Reading this order needs no wallet.'
        : 'Connect the requester or a dealer wallet to decrypt a private receipt.');
    }
    if (connected && o.stage === 'Open' && slot && typeof mod.placeBid === 'function') {
      const pid = `ask-${o.orderId}`;
      const already = Boolean(o.bidAt?.[slot - 1]);
      const ask = h('input', { id: pid, class: 'field', inputmode: 'decimal', placeholder: '108.50', autocomplete: 'off' });
      const send = h('button', { class: 'btn btn-primary', type: 'button' }, 'Encrypt & bid');
      if (already || late) {
        ask.disabled = true;
        send.disabled = true;
        notes.push(already ? 'You already bid on this order. Each dealer slot can bid once.' : 'The bid deadline has passed by your device clock, so a bid would be rejected.');
      }
      send.addEventListener('click', async () => {
        const p = parsePrice(ask.value);
        if (!p.ok) { logLine(log, p.error); ask.focus(); return; }
        if (await act(send, log, `Encrypted bid on order ${o.orderId}`, (onStatus) => mod.placeBid(o.orderId, p.cents, { onStatus }))) reload();
      });
      parts.push(h('div', { class: 'field-row' }, h('label', { for: pid, text: `Your ask for 100 EURC in USDC (slot ${slot})` }), ask, send));
    }
    if (connected && o.stage === 'Open' && typeof mod.closeOrder === 'function') {
      const b = btn('Close bidding', (onStatus) => mod.closeOrder(o.orderId, { onStatus }));
      if (o.bids < 3 && !late) {
        b.disabled = true;
        notes.push(`Bidding can close once all three dealers bid or after the deadline (${fmtTime(o.bidDeadline * 1000)}).`);
      }
    }
    if (connected && o.stage === 'Closed' && typeof mod.settleOrder === 'function') btn('Publish winner & settle', (onStatus) => mod.settleOrder(o.orderId, { onStatus }));
    if (connected && o.stage === 'Closed' && typeof mod.expireOrder === 'function') {
      const b = btn('Expire & refund everyone', (onStatus) => mod.expireOrder(o.orderId, { onStatus }));
      if (!expiresAt || now < expiresAt) {
        b.disabled = true;
        notes.push(`If nobody settles within 24 hours of closing, anyone can expire the order and refund every escrow. That becomes possible around ${fmtTime(expiresAt * 1000)}.`);
      } else {
        notes.push('Nobody settled within 24 hours of closing. Settle still works, or expire the order to refund every escrow.');
      }
    }
    if (o.stage === 'Expired') notes.push('This order expired without settlement. Every escrow was refunded.');
    if (notes.length) {
      notes.push('Times use your device clock as a best effort; the chain\u2019s block time decides what succeeds.');
      parts.push(...notes.map((t) => h('p', { class: 'hint', text: t })));
    }
    if (connected && (o.stage === 'Filled' || o.stage === 'NoFill' || o.stage === 'Expired') && o.role !== 'observer' && typeof mod.readMyReceipt === 'function') {
      const b = h('button', { class: 'btn btn-ghost', type: 'button' }, 'Decrypt my private receipt');
      b.addEventListener('click', () => act(b, log, 'Private receipt', async () => {
        const r = await mod.readMyReceipt(o.orderId);
        const show = (k, v, eurc = false) => (v == null ? null : `${k} ${eurc ? formatMeur(cents(v)) : `${formatUsd(cents(v))} USDC`}`);
        const items = r.role === 'merchant'
          ? [show('cap', r.maxPrice), show('budget', r.budget), show('price', r.price), show('delivered', r.delivered, true), show('change', r.change)]
          : [show('ask', r.ask), show('funded', r.funded, true), show('refund', r.refund, true), show('price', r.price), show('paid', r.paid)];
        logLine(log, `Private receipt (${r.role}): ${items.filter(Boolean).join(' \u00B7 ') || 'nothing to decrypt'}`);
        return null;
      }));
      row.append(b);
    }
    if (row.childElementCount) parts.push(row);
    view.replaceChildren(...parts);
  }

  function openCard(log) {
    const card = h('div', { class: 'live-card' }, h('h3', { text: 'Open a request' }),
      h('p', { class: 'hint', text: 'As requester: name three dealer wallets and lock an encrypted USDC cap for 100 EURC. This desk gives dealers 15 minutes to bid.' }));
    if (typeof mod.openOrder !== 'function') return card;
    const uid = Math.random().toString(36).slice(2, 7);
    const dealers = [1, 2, 3].map((n) => h('input', { id: `d${n}-${uid}`, class: 'field mono', placeholder: '0x\u2026', autocomplete: 'off', spellcheck: 'false' }));
    const cap = h('input', { id: `cap-${uid}`, class: 'field', inputmode: 'decimal', placeholder: '109.00', autocomplete: 'off' });
    const go = h('button', { class: 'btn btn-primary', type: 'button' }, 'Encrypt cap & open');
    go.addEventListener('click', async () => {
      const list = dealers.map((d) => d.value.trim());
      if (!list.every(isAddress)) { logLine(log, 'Enter three valid dealer addresses (0x followed by 40 hex characters).'); return; }
      const p = parsePrice(cap.value);
      if (!p.ok) { logLine(log, p.error); cap.focus(); return; }
      await act(go, log, 'Open request with encrypted cap', async (onStatus) => {
        const r = await mod.openOrder({ dealers: list, maxPriceCents: p.cents, onStatus });
        logLine(log, `Order ${r.orderId} is open. Share the id with your dealers.`);
        return r;
      });
    });
    card.append(
      ...dealers.map((d, i) => h('div', { class: 'field-row' }, h('label', { for: d.id, text: `Dealer slot ${pad(i + 1, 2)}` }), d)),
      h('div', { class: 'field-row' }, h('label', { for: cap.id, text: 'Cap for 100 EURC (USDC)' }), cap),
      go,
    );
    return card;
  }

  retryBtn.addEventListener('click', () => refresh());

  function show() {
    if (started) return;
    started = true;
    refresh();
  }

  return {
    show,
    revealLive() {
      wantLive = true;
      show();
      revealIfWanted();
    },
  };
}
