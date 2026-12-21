import { $, h } from './dom.js';
import { parsePrice, formatUsd, formatMeur, pad } from './money.js';
import {
  loadAdapter, normalizeRecord, normalizeDeployment, normalizeVerification, classifyError, withTimeout,
  explorerTxUrl, explorerAddressUrl, shortHex, isAddress, isTxHash, BSC_TESTNET_CHAIN_ID,
} from './evidence.js';
import { EMPTY_ART } from './art.js';

const DAY_SECONDS = 86_400;
const LOT_EURC_CENTS = 10_000;
const POLL_MS = 15_000;
const STORE_KEY = 'blindfill.desk.refs.v1';
const FINAL_STAGES = ['Filled', 'NoFill', 'Expired'];
const SIGNATURE_NOTE = 'Your wallet will ask for a private decryption signature. It is not a transaction, sends nothing on chain and costs no tBNB.';

/** True when the adapter refused a write because the order view it was started for went away. */
function isStaleView(err) {
  for (let e = err; e; e = e.cause) {
    for (const x of [e, e.error, e.info?.error]) if (x?.code === 'STALE_VIEW') return true;
  }
  return false;
}

const same = (a, b) => Boolean(a && b) && String(a).toLowerCase() === String(b).toLowerCase();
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
const usdc = (v) => `${formatUsd(cents(v) ?? 0)} USDC`;
const eurc = (v) => formatMeur(cents(v) ?? 0);

/**
 * Public order references (order id, kind, transaction hash) per account, kept for this tab only.
 * Decrypted values never go here.
 */
function loadRefs() {
  const out = new Map();
  try {
    const parsed = JSON.parse(globalThis.sessionStorage?.getItem(STORE_KEY) ?? '{}');
    for (const [account, list] of Object.entries(parsed ?? {})) {
      if (!isAddress(account) || !Array.isArray(list)) continue;
      out.set(account.toLowerCase(), list.filter((r) => /^\d{1,78}$/.test(r?.orderId) && (r.kind === 'open' || r.kind === 'bid'))
        .map((r) => ({ orderId: r.orderId, kind: r.kind, hash: isTxHash(r.hash) ? r.hash : null })));
    }
  } catch {}
  return out;
}

function saveRefs(refs) {
  try {
    globalThis.sessionStorage?.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(refs)));
  } catch {}
}

/**
 * @param {object} [wallet] controller from wallet.js
 * @param {object} [options]
 * @param {number} [options.pollMs] how often an active order lookup is re-read
 * @param {() => number} [options.clock] milliseconds since the epoch
 * @param {() => Promise<object>} [options.loadChain] resolves the chain adapter
 */
export function initReceipts(wallet, { pollMs = POLL_MS, clock = () => Date.now(), loadChain = loadAdapter } = {}) {
  const root = $('#evidence-root');
  const statusEl = $('#adapter-status');
  const retryBtn = $('#evidence-retry');
  const deployRoot = $('#deploy-root');
  const liveRoot = $('#live-root');
  const nowSec = () => Math.floor(clock() / 1000);
  let mod = null;
  let started = false;
  let busy = false;
  let deskMounted = false;
  let wantLive = false;

  // Every wallet change (account, chain, disconnect, or a reconnect to the same address) bumps `gen`.
  // Private results, activity lines and writes are bound to the { gen, address } they started under.
  let gen = 0;
  let lastWallet = wallet ? walletKey(wallet.state) : null;
  const desk = { body: null, log: null, typedId: '', activeId: null, watch: null, renderQueued: false, syncOpen: null, refsEl: null, showOrder: null };
  const refs = loadRefs();
  const pendingOpens = new Set();
  const inflight = new Set();

  function walletKey(s) {
    return `${s?.status ?? ''}|${s?.address ?? ''}`.toLowerCase();
  }
  const connected = () => {
    try {
      return typeof mod?.connectedAddress === 'function' ? mod.connectedAddress() || null : null;
    } catch {
      return null;
    }
  };
  const session = () => ({ gen, address: connected() });
  const live = (tok) => Boolean(tok) && tok.gen === gen && (tok.address ? same(connected(), tok.address) : !connected());

  function sessionChanged() {
    gen++;
    if (!desk.body || desk.renderQueued) return;
    desk.renderQueued = true;
    queueMicrotask(() => {
      desk.renderQueued = false;
      if (desk.body) renderConnect(desk.body);
    });
  }

  wallet?.subscribe((s) => {
    const k = walletKey(s);
    if (k === lastWallet) return;
    lastWallet = k;
    sessionChanged();
  });

  const onWake = () => {
    if (globalThis.document?.hidden) return;
    desk.watch?.refresh();
  };
  globalThis.document?.addEventListener?.('visibilitychange', onWake);
  globalThis.window?.addEventListener?.('focus', onWake);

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

  /** Re-reads the published evidence. The live desk is mounted once and never rebuilt here. */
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
          mod = await withTimeout(loadChain(), 30000, 'Loading the chain adapter');
        } catch (err) {
          const c = classifyError(err);
          const info = c.kind === 'unknown' || c.kind === 'network'
            ? { ...c, kind: 'missing', title: 'Chain adapter unavailable', message: 'The onchain module could not be loaded. Practice still works. Reload the page to try again.' }
            : c;
          setStatus('error', info.title);
          root.replaceChildren(withArt(notice(info)));
          if (!deskMounted) {
            deployRoot.replaceChildren();
            liveRoot.replaceChildren(withArt(notice(info)));
          }
          return;
        }
      }
      renderDeployment();
      if (!deskMounted) {
        deskMounted = true;
        try { mod.onWalletChange?.(sessionChanged); } catch {}
        renderLive();
      }
      let raw;
      try {
        raw = await withTimeout(Promise.resolve().then(() => mod.getEvidence()), 20000, 'Reading evidence');
      } catch (err) {
        const c = classifyError(err);
        setStatus('error', c.title);
        root.replaceChildren(withArt(notice(c)));
        return;
      }
      const records = (Array.isArray(raw) ? raw : []).map((r, i) => {
        try {
          return normalizeRecord(r, i);
        } catch {
          return { valid: false, problems: ['Record could not be read'], raw: r };
        }
      });
      const deployed = Boolean(safeDeployment());
      if (!records.length) {
        setStatus(deployed ? 'empty' : 'idle', deployed ? 'Deployed. No published example orders yet.' : 'Not deployed yet. No onchain receipts exist.');
        root.replaceChildren(withArt(notice(deployed
          ? { kind: 'empty', title: 'No published examples yet', message: 'The contracts are live on BSC testnet, but no settled example order has been published with this build. Orders you open on the Live desk tab appear under Your orders there.' }
          : { kind: 'not-deployed', title: 'Contracts not deployed yet', message: 'There is no published BlindFill deployment on BSC testnet yet, so there is nothing to show. This page will list real transactions once they exist. It never shows practice results.' })));
        return;
      }
      setStatus('ready', `${records.length} published example order${records.length === 1 ? '' : 's'} \u00B7 not live history`);
      root.replaceChildren(
        h('p', { class: 'ev-label' }, h('b', { text: 'Published examples, not live history.' }),
          ' These settled orders ship with this build as fixed samples. Each one is real and can be re-verified against BSC testnet. Orders you open are listed on the Live desk tab, not here.'),
        h('ol', { class: 'ev-list' }, records.map(safeRecord)),
      );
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
        d.contracts.map((c) => fact(c.name, h('span', { class: 'pair' },
          h('span', { class: 'pair-item' }, h('span', { class: 'pair-k', text: 'Contract' }), addrLink(c.address, c.name)),
          c.tx ? h('span', { class: 'pair-item' }, h('span', { class: 'pair-k', text: 'Deploy tx' }), txLink(c.tx, `${c.name} deployment`)) : null))),
        fact('Deployer', addrLink(d.deployer, 'Deployer')),
        fact('Block', h('span', { class: 'mono', text: d.block ?? '\u2014' })),
        fact('Runtime hash', h('span', { class: 'mono', title: d.runtimeHash ?? '', text: d.runtimeHash ? shortHex(d.runtimeHash, 10, 8) : '\u2014' })),
        d.compiler ? fact('Compiler', h('span', { class: 'mono', text: d.compiler })) : null,
      )));
  }

  /** One malformed example renders as its own small card instead of breaking the list. */
  function safeRecord(rec, i) {
    try {
      if (!Array.isArray(rec?.steps) || !Array.isArray(rec?.dealers)) throw new Error('malformed');
      return renderRecord(rec);
    } catch {
      return h('li', { class: 'ev-card is-malformed' },
        h('header', { class: 'ev-head' }, h('span', { class: 'micro', text: `Example ${i + 1}` }), h('span', { class: 'ev-outcome', text: 'Unreadable' })),
        h('p', { class: 'ev-warn', text: 'This published example is malformed and was skipped. The other examples are unaffected.' }));
    }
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
      const failedChecks = v.checks.filter((c) => c.ok === false).length;
      const summary = v.state === 'verified'
        ? `All ${v.checks.length} checks passed \u2014 view details`
        : v.state === 'failed'
          ? `${failedChecks} of ${v.checks.length} checks failed \u2014 view details`
          : 'Verification not confirmed \u2014 view details';
      out.replaceChildren(
        h('p', { class: 'verdict' }, h('b', { text: v.state === 'verified' ? 'Verified' : v.state === 'failed' ? 'Failed' : 'Not confirmed' }), ` ${v.message}`),
        v.checks.length ? h('details', { class: 'checks-details', open: v.state !== 'verified' },
          h('summary', { text: summary }),
          h('ul', { class: 'checks' }, v.checks.map((c) => h('li', { class: c.ok === true ? 'ok' : c.ok === false ? 'bad' : '' },
            h('span', { class: 'ck', 'aria-hidden': 'true', text: c.ok === true ? '\u2713' : c.ok === false ? '\u00D7' : '\u2013' }),
            h('span', { class: 'sr-only', text: c.ok === true ? 'Passed: ' : c.ok === false ? 'Failed: ' : 'Not run: ' }), c.label)))) : null,
      );
      btn.disabled = false;
      btn.textContent = v.state === 'unknown' ? 'Retry' : 'Verify again';
    });

    const outcome = rec.outcome === 'filled' ? `Filled \u00B7 slot ${pad(rec.winner, 2)}` : rec.outcome === 'no-fill' ? 'No fill' : 'Unknown outcome';
    return h('li', { class: `ev-card is-${rec.outcome}` },
      h('header', { class: 'ev-head' },
        h('span', { class: 'micro', text: `Example \u00B7 order ${rec.orderId ?? '?'}${rec.scenario ? ` \u00B7 ${rec.scenario}` : ''}` }),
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
    desk.body = null;
    liveRoot.replaceChildren();
    if (!mod || typeof mod.connectWallet !== 'function') return;
    const deployed = Boolean(safeDeployment());
    const hasWallet = wallet ? wallet.available() : typeof mod.hasInjectedWallet === 'function' && mod.hasInjectedWallet();
    const panel = h('section', { class: 'live', 'aria-labelledby': 'live-title' });
    const head = h('div', { class: 'live-head' },
      h('div', {},
        h('h2', { id: 'live-title', class: 'live-title', tabindex: '-1', text: 'Quote for real, with your own wallet' }),
        h('p', { class: 'live-lede', text: 'Reading public evidence and looking up orders is free and needs no signature. Claiming, authorizing, revoking, opening, bidding, closing, settling and expiring are state changes: each one is a BSC testnet transaction your wallet signs and pays a small fee for in tBNB (testnet BNB, no real value). Decrypting your balances or receipts is different: it asks for a private signature only, sends no transaction and costs no tBNB.' })));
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
      resetDesk();
      body.append(
        h('p', { class: 'live-note', text: 'No browser wallet detected. Install or enable an EVM wallet to quote onchain. Looking up an order and the published examples on the Onchain receipts tab work without one.' }),
        h('div', { class: 'live-grid' }, orderCard()),
        desk.log,
      );
      openPendingOrder();
      return;
    }
    desk.body = body;
    renderConnect(body);
    openPendingOrder();
  }

  let pendingOrderId = null;
  function openPendingOrder() {
    if (!pendingOrderId || !desk.showOrder) return;
    const id = pendingOrderId;
    pendingOrderId = null;
    desk.showOrder(id);
  }

  /** Scrolls to the live desk once it is on screen; used by the header wallet button. */
  function revealIfWanted() {
    if (!wantLive || busy || !liveRoot.firstChild) return;
    wantLive = false;
    setTimeout(() => {
      const title = liveRoot.querySelector('.live-title');
      if (!title) return;
      liveRoot.scrollIntoView?.({ block: 'start' });
      title.focus({ preventScroll: true });
    }, 60);
  }

  function errText(err) {
    try {
      if (typeof mod?.errorMessage === 'function') return String(mod.errorMessage(err)).slice(0, 240);
    } catch {}
    return String(err?.message ?? err ?? 'Request failed').slice(0, 240);
  }

  /** Appends an activity line, but only while the wallet session it belongs to is still current. */
  function say(tok, text, { bad = false, hash } = {}) {
    if (!live(tok) || !desk.log) return;
    desk.log.append(h('li', { class: bad ? 'bad' : null }, h('span', { text }), hash && isTxHash(hash) ? txLink(hash, text) : null));
  }

  function setBusy(button, text) {
    if (!button) return;
    if (button.dataset.label == null) button.dataset.label = button.textContent;
    button.disabled = true;
    button.textContent = text;
  }
  function clearBusy(button) {
    if (!button || button.dataset.label == null) return;
    button.disabled = false;
    button.textContent = button.dataset.label;
    delete button.dataset.label;
  }
  /** Re-enables buttons that were rebuilt as Pending for `key` while the original was busy. */
  function releasePending(key) {
    for (const b of liveRoot.querySelectorAll('button')) {
      if (b.dataset.pending !== key) continue;
      delete b.dataset.pending;
      clearBusy(b);
    }
  }

  /** Simple wallet actions (faucet, authorize, revoke, balances). One at a time per account and label. */
  async function act(button, label, fn) {
    const tok = session();
    if (!tok.address) { say(tok, `${label} failed: Connect a wallet first.`, { bad: true }); return null; }
    const key = `${tok.address.toLowerCase()}:${label}`;
    if (inflight.has(key)) return null;
    inflight.add(key);
    setBusy(button, 'Waiting for wallet\u2026');
    try {
      const res = await fn((s) => say(tok, `${label}: ${String(s).slice(0, 200)}`), tok);
      if (res !== null) say(tok, `${label}: done`, { hash: res?.hash });
      return res;
    } catch (err) {
      say(tok, `${label} failed: ${errText(err)}`, { bad: true });
      return null;
    } finally {
      inflight.delete(key);
      clearBusy(button);
    }
  }

  /**
   * Private balance preflight before an escrowing write. Returns a message when the write must not be
   * sent (short, unreadable, or not checkable), or null when the balance covers `need` cents.
   */
  async function checkBalance(tok, asset, need, lead) {
    const name = asset === 'usd' ? 'USDC' : 'EURC';
    const show = asset === 'usd' ? usdc : eurc;
    if (typeof mod.readMyBalances !== 'function') return `This build cannot check your ${name} balance privately, so nothing was sent.`;
    say(tok, `${lead}: checking your ${name} balance privately before sending. ${SIGNATURE_NOTE}`);
    let r;
    try {
      r = await mod.readMyBalances();
    } catch (err) {
      return `Could not check your ${name} balance privately (${errText(err)}). Nothing was sent.`;
    }
    const have = r?.[asset];
    if (typeof have !== 'bigint') return `Your ${name} balance could not be read. Nothing was sent.`;
    const want = BigInt(need);
    if (have < want) {
      return `Your ${name} balance is ${show(have)}, short of the ${show(want)} this needs by ${show(want - have)}. Claim test ${name}${asset === 'usd' ? ' or lower the cap' : ''}, then try again. Nothing was sent.`;
    }
    return null;
  }

  const chainNowOf = (o, readAt) => {
    const t = Number(o?.chainTime);
    return Number.isFinite(t) && t > 0 ? t + Math.floor((clock() - readAt) / 1000) : nowSec();
  };

  /**
   * One order write: optional private balance check, then a fresh public read checked against the
   * rule the contract enforces, then a final session check right before the wallet is asked to sign.
   * `send` receives the view predicate so the adapter can re-check it after its own async steps and at
   * the wallet prompt itself.
   */
  async function runWrite({ tok, orderId, kind, label, button, balance, check, send, done, viewCurrent = () => true }) {
    const lead = `Order ${orderId} \u00B7 ${label}`;
    if (!tok.address) { say(tok, `${lead}: connect a wallet first.`, { bad: true }); return; }
    const key = `${tok.address.toLowerCase()}:${orderId}:${kind}`;
    if (inflight.has(key)) return;
    inflight.add(key);
    setBusy(button, 'Checking\u2026');
    const stop = (msg) => say(tok, `${lead}: ${msg}`, { bad: true });
    const cancelled = () => stop('cancelled because the order view changed. Nothing was sent.');
    const viewMoved = () => !viewCurrent() && (cancelled(), true);
    const stillWanted = () => live(tok) && viewCurrent();
    try {
      if (balance) {
        const problem = await checkBalance(tok, balance.asset, balance.cents, lead);
        if (!live(tok) || viewMoved()) return;
        if (problem) return stop(problem);
      }
      if (!live(tok) || viewMoved()) return;
      let fresh;
      const readAt = clock();
      try {
        fresh = await mod.readOrder(orderId);
      } catch (err) {
        return stop(`could not re-read the order (${errText(err)}). Nothing was sent.`);
      }
      if (!live(tok) || viewMoved()) return;
      const problem = fresh ? check(fresh, chainNowOf(fresh, readAt)) : 'the order no longer exists.';
      if (problem) return stop(`${problem} Nothing was sent.`);
      setBusy(button, 'Waiting for wallet\u2026');
      const res = await send((s) => say(tok, `${lead}: ${String(s).slice(0, 200)}`), stillWanted);
      const text = done?.(res) ?? 'transaction confirmed.';
      say(tok, `${lead}: ${text}`, { hash: res?.hash });
    } catch (err) {
      if (isStaleView(err)) cancelled();
      else stop(`failed: ${errText(err)}`);
    } finally {
      inflight.delete(key);
      clearBusy(button);
      desk.watch?.refresh({ force: true });
    }
  }

  function addRef(address, ref) {
    if (!address || !ref?.orderId) return;
    const k = address.toLowerCase();
    const list = refs.get(k) ?? [];
    if (!list.some((r) => r.orderId === String(ref.orderId) && r.kind === ref.kind)) {
      list.unshift({ orderId: String(ref.orderId), kind: ref.kind, hash: isTxHash(ref.hash) ? ref.hash : null });
    }
    refs.set(k, list.slice(0, 20));
    saveRefs(refs);
    renderRefs();
  }

  function resetDesk() {
    desk.watch?.stop();
    desk.watch = null;
    desk.syncOpen = null;
    desk.refsEl = null;
    desk.showOrder = null;
    desk.log = h('ol', { class: 'live-log', 'aria-live': 'polite' });
  }

  function renderConnect(body) {
    resetDesk();
    const tok = session();
    body.replaceChildren();
    if (!tok.address) {
      const connecting = wallet?.state?.status === 'connecting';
      const btn = h('button', { class: 'btn btn-primary', type: 'button' }, connecting ? 'Waiting for wallet\u2026' : 'Connect wallet');
      btn.disabled = connecting;
      btn.addEventListener('click', async () => {
        if (!wallet) {
          setBusy(btn, 'Waiting for wallet\u2026');
          try {
            await mod.connectWallet();
            sessionChanged();
          } catch (err) {
            say(tok, `Connect failed: ${errText(err)}`, { bad: true });
          } finally {
            clearBusy(btn);
          }
          return;
        }
        setBusy(btn, 'Waiting for wallet\u2026');
        const ok = await wallet.connect();
        if (btn.isConnected) {
          clearBusy(btn);
          if (!ok && wallet.state.message) say(tok, `Connect: ${wallet.state.message}`, { bad: true });
        }
      });
      const hint = wallet?.usesReown()
        ? 'Opens the WalletConnect modal: scan the QR code, open a mobile wallet, or pick a browser wallet. BSC testnet (chain 97) only.'
        : 'Switches your wallet to BSC testnet (chain 97) if needed.';
      body.append(
        h('div', { class: 'live-row' }, btn, h('p', { class: 'hint', text: hint })),
        h('div', { class: 'live-grid' }, orderCard()),
        desk.log,
      );
      return;
    }
    const disconnect = h('button', { class: 'btn btn-ghost', type: 'button' }, 'Disconnect');
    disconnect.addEventListener('click', async () => {
      disconnect.disabled = true;
      if (wallet) await wallet.disconnect();
      else mod.disconnectWallet?.();
      sessionChanged();
    });
    desk.refsEl = h('div', { class: 'my-orders' });
    body.append(
      h('div', { class: 'live-row' }, h('span', { class: 'who' }, h('i', { 'aria-hidden': 'true' }), 'Connected ', addrLink(tok.address, 'Your wallet')), disconnect),
      h('div', { class: 'live-grid' }, fundsCard(), orderCard(), openCard()),
      desk.refsEl,
      h('h3', { class: 'micro', text: 'Activity' }), desk.log,
    );
    renderRefs();
  }

  /** Public references for the connected account: order id, what it did, and the transaction. */
  function renderRefs() {
    const el = desk.refsEl;
    const address = connected();
    if (!el || !address) return;
    const k = address.toLowerCase();
    const list = refs.get(k) ?? [];
    const pending = pendingOpens.has(k);
    if (!list.length && !pending) { el.replaceChildren(); return; }
    el.replaceChildren(
      h('h3', { class: 'micro', text: 'Your orders \u00B7 this wallet, this tab' }),
      h('ul', { class: 'ref-list' },
        pending ? h('li', { class: 'is-pending' }, h('span', { text: 'Opening an order\u2026 confirm in your wallet' })) : null,
        list.map((r) => {
          const view = h('button', { class: 'link-btn', type: 'button' }, 'View & check funding');
          view.addEventListener('click', () => desk.showOrder?.(r.orderId));
          return h('li', {},
            h('span', { class: 'mono', text: `Order ${r.orderId}` }),
            h('span', { class: 'ref-kind', text: r.kind === 'open' ? 'opened' : 'bid sent' }),
            r.hash ? txLink(r.hash, `Order ${r.orderId} ${r.kind}`) : null,
            view);
        })));
  }

  function fundsCard() {
    const card = h('div', { class: 'live-card' }, h('h3', { text: 'Test funds' }),
      h('p', { class: 'hint', text: 'Test tokens on BSC testnet: EURC and USDC here are labels for demo tokens, not real Circle assets, and have no monetary value. Dealers fund 100.00 EURC per quote; requesters fund their cap in USDC. The faucets are public: anyone can claim, and each claim and its amount are visible on chain. Balances after that are encrypted.' }),
      h('p', { class: 'hint', text: 'Authorizing makes BlindFill an operator of that token for one day; the authorization then expires by itself. Revoke ends it now. Each of these is a transaction paid in tBNB.' }));
    const row = h('div', { class: 'btn-row' });
    const add = (label, fn) => { const b = h('button', { class: 'btn btn-ghost', type: 'button' }, label); b.addEventListener('click', () => act(b, label, fn)); row.append(b); };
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
      add('Decrypt my balances', async (onStatus, tok) => {
        onStatus(SIGNATURE_NOTE);
        const r = await mod.readMyBalances();
        say(tok, `Your balances: ${eurc(r.eur)} \u00B7 ${usdc(r.usd)} (demo test tokens, decrypted for you only, not saved)`);
        return null;
      });
    }
    card.append(row);
    return card;
  }

  function orderCard() {
    const uid = Math.random().toString(36).slice(2, 7);
    const input = h('input', { id: `order-${uid}`, inputmode: 'numeric', autocomplete: 'off', placeholder: '1', class: 'field' });
    input.value = desk.typedId;
    const lookup = h('button', { class: 'btn', type: 'button' }, 'Look up');
    const info = h('div', { class: 'order-info' });
    const priv = h('div', { class: 'private-out', 'aria-live': 'polite' });
    const view = h('div', { class: 'order-view', 'aria-live': 'polite' }, info, priv);
    const canRead = typeof mod.readOrder === 'function';
    const card = h('div', { class: 'live-card' }, h('h3', { text: 'Find an order' }),
      h('div', { class: 'field-row' }, h('label', { for: input.id, text: 'Order id' }),
        h('div', { class: 'lookup-row' }, input, lookup)),
      canRead ? h('div', { class: 'quick-row' }, [3, 2, 1].map((n) => {
        const b = h('button', { class: n === 3 ? 'chip-btn accent' : 'chip-btn', type: 'button' }, `Inspect Order ${n}`);
        b.addEventListener('click', () => quick(String(n)));
        return b;
      })) : null,
      view);
    if (!canRead) { lookup.disabled = true; return card; }

    // `seq` changes on every edit and lookup, so a read only renders if nothing newer happened meanwhile.
    // `viewGen` changes on edits and user lookups only (not polls); writes and private results are bound to it.
    // `privGen` also changes when a refresh of the same order moves its stage, the wallet's role or the
    // wallet's own bid. Only private results are bound to it, so a poll never cancels a pending write.
    let seq = 0;
    let viewGen = 0;
    let privGen = 0;
    let reading = false;
    let queued = false;
    let timer = null;
    let shown = null;
    const watch = {
      stop: () => { clearTimeout(timer); timer = null; },
      refresh: (opts) => poll(opts),
    };
    desk.watch = watch;
    const cardLive = () => desk.watch === watch;

    const clearView = () => { shown = null; info.replaceChildren(); priv.replaceChildren(); };
    // Drops the shown order, its private details, any queued lookup, and binds out in-flight reads and writes.
    const invalidate = () => {
      seq++;
      viewGen++;
      queued = false;
      watch.stop();
      desk.activeId = null;
      clearView();
    };
    input.addEventListener('input', () => {
      invalidate();
      desk.typedId = input.value;
    });

    async function load() {
      const raw = input.value.trim();
      const invalid = !/^\d{1,18}$/.test(raw);
      const orderId = invalid ? null : String(BigInt(raw));
      const missing = () => info.replaceChildren(h('p', { class: 'hint', text: `No order ${orderId} exists. Order ids start at 1.` }));
      if (invalid || orderId === '0') {
        invalidate();
        if (invalid) info.replaceChildren(h('p', { class: 'bad', text: 'Enter a whole-number order id.' }));
        else missing();
        return;
      }
      // An explicit lookup, even of the same id, drops private details and any pending private read.
      viewGen++;
      priv.replaceChildren();
      // One read at a time (Enter bypasses the disabled button); a lookup during a read runs after it.
      if (reading) { queued = true; return; }
      const token = ++seq;
      watch.stop();
      reading = true;
      setBusy(lookup, 'Reading\u2026');
      const readAt = clock();
      let failed = false;
      let o;
      try {
        o = await mod.readOrder(orderId);
      } catch {
        failed = true;
      } finally {
        reading = false;
        clearBusy(lookup);
      }
      const current = token === seq;
      if (queued) {
        queued = false;
        if (!current) { load(); return; }
      }
      if (!current || !cardLive()) return;
      if (failed) { clearView(); info.replaceChildren(h('p', { class: 'bad', text: `Order ${orderId} could not be read right now. Please try again.` })); return; }
      if (o == null) { clearView(); missing(); return; }
      show(orderId, o, readAt, { force: true });
    }

    async function poll({ force = false } = {}) {
      if (!shown || reading || !cardLive()) return;
      const token = seq;
      const { orderId } = shown;
      watch.stop();
      reading = true;
      const readAt = clock();
      let o;
      let failed = false;
      try {
        o = await mod.readOrder(orderId);
      } catch {
        failed = true;
      } finally {
        reading = false;
      }
      if (queued) { queued = false; load(); return; }
      if (token !== seq || !cardLive() || shown?.orderId !== orderId) return;
      if (failed || o == null) { schedule(); return; }
      show(orderId, o, readAt, { force });
    }

    function signature(o, now) {
      const late = now >= o.bidDeadline;
      const expirable = Boolean(o.closedAt) && now >= o.closedAt + DAY_SECONDS;
      return JSON.stringify([o.stage, o.bids, o.bidAt, o.closedAt, o.winner, o.role, o.merchant, o.dealers, o.bidDeadline, late, expirable]);
    }

    const ownBidAt = (o) => {
      const m = /^dealer([123])$/.exec(String(o?.role ?? ''));
      return m ? Number(o.bidAt?.[Number(m[1]) - 1] ?? 0) : 0;
    };
    // Private details describe the order as it was when they were read; these changes make them wrong.
    const privateStale = (a, b) => a.stage !== b.stage || a.role !== b.role || ownBidAt(a) !== ownBidAt(b);

    function show(orderId, o, readAt, { force }) {
      const order = { ...o, orderId: o.orderId ?? orderId };
      const prev = shown;
      const next = { orderId, o: order, readAt, sig: signature(order, chainNowOf(order, readAt)) };
      shown = next;
      desk.activeId = orderId;
      desk.typedId = input.value;
      if (!prev || prev.orderId !== orderId || privateStale(prev.o, order)) {
        privGen++;
        priv.replaceChildren();
      }
      if (!force && prev && prev.orderId === orderId && prev.sig === next.sig) { schedule(); return; }
      // Keep a half-typed ask and its focus across re-renders.
      const oldAsk = info.querySelector('input.ask');
      const askValue = oldAsk?.value ?? '';
      const hadFocus = Boolean(oldAsk) && globalThis.document?.activeElement === oldAsk;
      renderOrder(info, priv, next, { cardLive, viewGen: () => viewGen, privGen: () => privGen });
      const newAsk = info.querySelector('input.ask');
      if (newAsk && oldAsk) {
        newAsk.value = askValue;
        if (hadFocus && !newAsk.disabled) newAsk.focus({ preventScroll: true });
      }
      schedule();
    }

    function schedule() {
      watch.stop();
      if (!shown || !cardLive() || FINAL_STAGES.includes(shown.o.stage)) return;
      const now = chainNowOf(shown.o, shown.readAt);
      const o = shown.o;
      const boundary = o.stage === 'Open' ? o.bidDeadline : o.stage === 'Closed' && o.closedAt ? o.closedAt + DAY_SECONDS : null;
      let wait = pollMs;
      if (boundary && boundary >= now) wait = Math.min(wait, (boundary - now + 1) * 1000);
      timer = setTimeout(() => {
        timer = null;
        if (globalThis.document?.hidden) return;
        poll();
      }, Math.max(Math.min(1000, pollMs), wait));
    }

    /** One-click selection, shared by the inspect chips and programmatic reveals. */
    const quick = (id) => {
      input.value = id;
      invalidate();
      desk.typedId = id;
      load();
    };
    /** Programmatic selection; `auto` never replaces an order being viewed or an id being typed. */
    desk.showOrder = (orderId, { auto = false } = {}) => {
      const id = String(orderId ?? '');
      if (!/^\d{1,18}$/.test(id) || !cardLive()) return;
      if (auto && (desk.activeId || (input.value.trim() && input.value.trim() !== id))) return;
      quick(id);
    };
    lookup.addEventListener('click', load);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); load(); } });
    if (desk.activeId && /^\d+$/.test(desk.activeId)) {
      input.value = desk.activeId;
      queueMicrotask(load);
    }
    return card;
  }

  function renderOrder(info, priv, shownOrder, { cardLive, viewGen, privGen = () => 0 }) {
    const { o, readAt } = shownOrder;
    const orderId = String(o.orderId);
    const tok = session();
    const now = chainNowOf(o, readAt);
    const chainClock = Number.isFinite(Number(o.chainTime)) && Number(o.chainTime) > 0;
    const slot = /^dealer[123]$/.test(o.role) ? Number(o.role.slice(-1)) : 0;
    const late = now >= o.bidDeadline;
    const expiresAt = o.closedAt ? o.closedAt + DAY_SECONDS : 0;
    const settled = o.stage === 'Filled' || o.stage === 'NoFill';
    const stageText = o.stage === 'Expired' ? 'Expired \u00B7 refunded, not settled' : String(o.stage);
    const dealers = Array.isArray(o.dealers) ? o.dealers : [];
    const parts = [
      h('dl', { class: 'ev-facts' },
        fact('Order ID', h('span', { class: 'mono', text: orderId })),
        fact('Stage', h('span', { class: 'mono', text: stageText })),
        fact('Your role', h('span', { class: 'mono', text: String(o.role ?? 'observer') })),
        fact('Requester', addrLink(o.merchant, 'Requester')),
        [0, 1, 2].map((i) => fact(`Dealer ${pad(i + 1, 2)}${o.bidAt?.[i] ? ' \u00B7 bid' : ''}`, addrLink(dealers[i], `Dealer ${i + 1}`))),
        fact('Bids', h('span', { class: 'mono', text: `${o.bids} of 3` })),
        fact('Deadline', h('span', { class: 'mono', text: fmtTime(o.bidDeadline * 1000) })),
        settled && o.winner != null ? fact('Winning slot', h('span', { class: 'mono', text: o.winner ? pad(o.winner, 2) : 'None, no fill' })) : null),
    ];
    const isConnected = Boolean(tok.address);
    const vg = viewGen();
    const viewCurrent = () => cardLive() && viewGen() === vg;
    const row = h('div', { class: 'btn-row' });
    const notes = [];
    const writeBtn = (kind, label, cls = 'btn btn-ghost') => {
      const b = h('button', { class: cls, type: 'button' }, label);
      const key = tok.address ? `${tok.address.toLowerCase()}:${orderId}:${kind}` : null;
      if (key && inflight.has(key)) {
        b.disabled = true;
        b.textContent = 'Pending\u2026';
        b.dataset.label = label;
        b.dataset.pending = key;
      }
      return b;
    };

    if (!isConnected && ['Open', 'Closed', 'Filled', 'NoFill', 'Expired'].includes(o.stage)) {
      notes.push(o.stage === 'Open' || o.stage === 'Closed'
        ? 'Connect a wallet to bid, close, settle or expire. Reading this order needs no wallet.'
        : 'Connect the requester or a dealer wallet to decrypt a private receipt.');
    }
    if (isConnected && o.stage === 'Open' && slot && typeof mod.placeBid === 'function') {
      const pid = `ask-${orderId}-${Math.random().toString(36).slice(2, 6)}`;
      const already = Boolean(o.bidAt?.[slot - 1]);
      const ask = h('input', { id: pid, class: 'field ask', inputmode: 'decimal', placeholder: '108.50', autocomplete: 'off' });
      const send = writeBtn('bid', 'Encrypt & bid', 'btn btn-primary');
      if (already || late) {
        ask.disabled = true;
        send.disabled = true;
        notes.push(already ? 'You already bid on this order. Each dealer slot can bid once.' : 'The bid deadline has passed, so a bid would be rejected.');
      }
      send.addEventListener('click', () => {
        const p = parsePrice(ask.value);
        if (!p.ok) { say(tok, `Order ${orderId} \u00B7 bid: ${p.error}`, { bad: true }); ask.focus(); return; }
        runWrite({
          tok, orderId, kind: 'bid', label: 'Encrypted bid', button: send, viewCurrent,
          balance: { asset: 'eur', cents: LOT_EURC_CENTS },
          check: (f, t) => (f.stage !== 'Open' ? `the order is ${f.stage}, not open.`
            : !same(f.dealers?.[slot - 1], tok.address) ? `this wallet is not dealer slot ${slot} on this order.`
              : f.bidAt?.[slot - 1] ? 'you already bid on this order.'
                : t >= f.bidDeadline ? 'the bid deadline has passed by chain time.' : null),
          send: (onStatus, current) => mod.placeBid(orderId, p.cents, { onStatus, viewCurrent: current }),
          done: (res) => {
            addRef(tok.address, { orderId, kind: 'bid', hash: res?.hash });
            return 'bid submitted and confirmed. Submitted does not mean funded: check your escrow privately.';
          },
        });
      });
      parts.push(h('div', { class: 'field-row' }, h('label', { for: pid, text: `Your ask for 100 EURC in USDC (slot ${slot})` }), ask, send));
    }
    if (isConnected && o.stage === 'Open' && typeof mod.closeOrder === 'function') {
      const b = writeBtn('close', 'Close bidding');
      b.addEventListener('click', () => runWrite({
        tok, orderId, kind: 'close', label: 'Close bidding', button: b, viewCurrent,
        check: (f, t) => (f.stage !== 'Open' ? `the order is ${f.stage}, not open.` : f.bids < 3 && t < f.bidDeadline ? 'bidding can only close once all three dealers bid or the deadline passes.' : null),
        send: (onStatus, current) => mod.closeOrder(orderId, { onStatus, viewCurrent: current }),
      }));
      row.append(b);
      if (o.bids < 3 && !late) {
        b.disabled = true;
        notes.push(`Bidding can close once all three dealers bid or after the deadline (${fmtTime(o.bidDeadline * 1000)}).`);
      }
    }
    if (isConnected && o.stage === 'Closed' && typeof mod.settleOrder === 'function') {
      const b = writeBtn('settle', 'Publish winner & settle');
      b.addEventListener('click', () => runWrite({
        tok, orderId, kind: 'settle', label: 'Settle', button: b, viewCurrent,
        check: (f) => (f.stage !== 'Closed' ? `the order is ${f.stage}, not closed.` : null),
        send: (onStatus, current) => mod.settleOrder(orderId, { onStatus, viewCurrent: current }),
      }));
      row.append(b);
    }
    if (isConnected && o.stage === 'Closed' && typeof mod.expireOrder === 'function') {
      const b = writeBtn('expire', 'Expire & refund everyone');
      b.addEventListener('click', () => runWrite({
        tok, orderId, kind: 'expire', label: 'Expire', button: b, viewCurrent,
        check: (f, t) => (f.stage !== 'Closed' ? `the order is ${f.stage}, not closed.` : !f.closedAt || t < f.closedAt + DAY_SECONDS ? 'the 24-hour settlement grace has not passed yet.' : null),
        send: (onStatus, current) => mod.expireOrder(orderId, { onStatus, viewCurrent: current }),
      }));
      row.append(b);
      if (!expiresAt || now < expiresAt) {
        b.disabled = true;
        notes.push(`If nobody settles within 24 hours of closing, anyone can expire the order and refund every escrow. That becomes possible around ${fmtTime(expiresAt * 1000)}.`);
      } else {
        notes.push('Nobody settled within 24 hours of closing. Settle still works, or expire the order to refund every escrow.');
      }
    }
    if (o.stage === 'Expired') notes.push('This order expired without settlement. There is no winner, and every escrow was refunded.');
    if (notes.length && !FINAL_STAGES.includes(o.stage)) {
      notes.push(chainClock
        ? 'Times follow the latest block time and refresh on their own; the chain decides what succeeds.'
        : 'Times use your device clock as a best effort; the chain\u2019s block time decides what succeeds.');
    }
    parts.push(...notes.map((t) => h('p', { class: 'hint', text: t })));

    if (isConnected && o.role && o.role !== 'observer' && o.stage !== 'None' && typeof mod.readMyReceipt === 'function') {
      const early = o.stage === 'Open' || o.stage === 'Closed';
      const b = writeBtn('receipt', early ? 'Check my escrow privately' : 'Decrypt my private receipt');
      b.addEventListener('click', async () => {
        const key = `${tok.address.toLowerCase()}:${orderId}:receipt`;
        if (inflight.has(key)) return;
        const pg = privGen();
        const current = () => live(tok) && viewCurrent() && privGen() === pg;
        inflight.add(key);
        setBusy(b, 'Waiting for signature\u2026');
        priv.replaceChildren(h('p', { class: 'hint', text: `Order ${orderId}: ${SIGNATURE_NOTE}` }));
        let r;
        let error = null;
        try {
          r = await mod.readMyReceipt(orderId);
        } catch (err) {
          error = errText(err);
        } finally {
          inflight.delete(key);
          clearBusy(b);
          releasePending(key);
        }
        if (!current()) return;
        priv.replaceChildren(error
          ? h('p', { class: 'bad', text: `Order ${orderId}: the private check failed (${error}). Nothing was changed.` })
          : privateCard(r, orderId, o.stage));
      });
      row.append(b);
    }
    if (row.childElementCount) parts.push(row);
    info.replaceChildren(...parts);
  }

  /** Renders decrypted values for this wallet only. They are kept in the page, never in storage. */
  function privateCard(r, orderId, stage) {
    const role = r?.role;
    if (!role || role === 'observer') {
      return h('p', { class: 'hint', text: `Order ${orderId}: this wallet has no private data on this order.` });
    }
    const done = FINAL_STAGES.includes(stage);
    const was = done ? 'was' : 'is';
    const rows = [];
    const row = (k, v, fmt) => { if (v != null) rows.push(fact(k, h('span', { class: 'mono', text: fmt(v) }))); };
    let funded = null;
    let verdict;
    if (role === 'merchant') {
      const cap = cents(r.maxPrice);
      const budget = cents(r.budget);
      funded = budget != null && budget > 0 && (cap == null || budget >= cap);
      verdict = funded
        ? `${usdc(r.budget)} ${was} escrowed for your ${usdc(r.maxPrice)} cap.`
        : `${usdc(r.budget)} ${was} escrowed${cap != null ? `, short of your ${usdc(r.maxPrice)} cap` : ''}. ${done
          ? 'An unfunded cap counted as zero, so no quote could fill and every escrow was refunded.'
          : 'An unfunded cap counts as zero, so no quote can fill and every escrow is refunded.'}`;
      row('Cap', r.maxPrice, usdc);
      row('Escrowed budget', r.budget, usdc);
      row('Fill price', r.price, usdc);
      row('Delivered', r.delivered, eurc);
      row('Change back', r.change, usdc);
    } else {
      const f = cents(r.funded);
      if (f == null) {
        verdict = done ? 'No escrow was found for your slot on this order.' : 'No escrow found for your slot yet. Bid first, then check again.';
      } else {
        funded = f >= LOT_EURC_CENTS;
        verdict = funded
          ? `${eurc(r.funded)} ${was} escrowed for your ask.`
          : `${eurc(r.funded)} ${was} escrowed, short of ${eurc(LOT_EURC_CENTS)} by ${eurc(LOT_EURC_CENTS - f)}. ${done
            ? 'An unfunded quote could not win; the escrow was refunded.'
            : 'An unfunded quote cannot win; the escrow is refunded.'}`;
      }
      row('Your ask', r.ask, usdc);
      row('Escrowed', r.funded, eurc);
      row('Refund', r.refund, eurc);
      row('Fill price', r.price, usdc);
      row('Paid to you', r.paid, usdc);
    }
    const badge = funded === true ? 'Funded' : funded === false ? 'Not funded' : 'No escrow';
    return h('div', { class: `private-card is-${funded === true ? 'funded' : funded === false ? 'short' : 'none'}` },
      h('p', { class: 'priv-verdict' }, h('b', { class: 'badge', text: badge }), ` Order ${orderId} \u00B7 ${role}${stage === 'Expired' ? ' \u00B7 expired and refunded' : ''}. ${verdict}`),
      rows.length ? h('dl', { class: 'ev-facts' }, rows) : null,
      h('p', { class: 'hint', text: 'Decrypted for this wallet only. Not saved anywhere.' }));
  }

  function openCard() {
    const tok = session();
    const k = tok.address.toLowerCase();
    const card = h('div', { class: 'live-card' }, h('h3', { text: 'Open a request' }),
      h('p', { class: 'hint', text: 'As requester: name three dealer wallets and lock an encrypted USDC cap for 100 EURC. This desk gives dealers 15 minutes to bid. Your USDC balance is checked privately first, but it can still change before the order is mined, so check your escrow privately after opening.' }));
    if (typeof mod.openOrder !== 'function') return card;
    const uid = Math.random().toString(36).slice(2, 7);
    const dealers = [1, 2, 3].map((n) => h('input', { id: `d${n}-${uid}`, class: 'field mono', placeholder: '0x\u2026', autocomplete: 'off', spellcheck: 'false' }));
    const cap = h('input', { id: `cap-${uid}`, class: 'field', inputmode: 'decimal', placeholder: '109.00', autocomplete: 'off' });
    const go = h('button', { class: 'btn btn-primary', type: 'button' }, 'Encrypt cap & open');
    const sync = () => {
      const pending = pendingOpens.has(k);
      go.disabled = pending;
      go.textContent = pending ? 'Opening\u2026' : 'Encrypt cap & open';
    };
    desk.syncOpen = sync;
    sync();
    go.addEventListener('click', async () => {
      if (pendingOpens.has(k)) return;
      const lead = 'Open request';
      const list = dealers.map((d) => d.value.trim());
      if (!list.every(isAddress)) { say(tok, `${lead}: enter three valid dealer addresses (0x followed by 40 hex characters).`, { bad: true }); return; }
      if (new Set(list.map((a) => a.toLowerCase())).size !== 3) { say(tok, `${lead}: the three dealer addresses must be different.`, { bad: true }); return; }
      if (list.some((a) => same(a, tok.address))) { say(tok, `${lead}: your own wallet cannot also be a dealer.`, { bad: true }); return; }
      const p = parsePrice(cap.value);
      if (!p.ok) { say(tok, `${lead}: ${p.error}`, { bad: true }); cap.focus(); return; }
      pendingOpens.add(k);
      desk.syncOpen?.();
      renderRefs();
      try {
        const problem = await checkBalance(tok, 'usd', p.cents, lead);
        if (problem) { say(tok, `${lead}: ${problem}`, { bad: true }); return; }
        if (!live(tok)) return;
        const r = await mod.openOrder({ dealers: list, maxPriceCents: p.cents, onStatus: (s) => say(tok, `${lead}: ${String(s).slice(0, 200)}`) });
        addRef(tok.address, { orderId: r?.orderId, kind: 'open', hash: r?.hash });
        say(tok, `Order ${r?.orderId} submitted and confirmed. Submitted does not mean funded: check your escrow privately before sharing the id.`, { hash: r?.hash });
        if (live(tok)) desk.showOrder?.(r?.orderId, { auto: true });
      } catch (err) {
        say(tok, `${lead} failed: ${errText(err)}`, { bad: true });
      } finally {
        pendingOpens.delete(k);
        desk.syncOpen?.();
        renderRefs();
      }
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
    /** Visiting the Live desk tab mounts the desk right away, optionally loading a linked order id. */
    showLive(orderId = null) {
      if (orderId != null && /^\d{1,18}$/.test(String(orderId))) pendingOrderId = String(orderId);
      show();
      openPendingOrder();
    },
    revealLive() {
      wantLive = true;
      show();
      revealIfWanted();
    },
  };
}
