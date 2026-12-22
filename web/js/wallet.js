// Wallet connection for the header and the live desk. One controller owns the Reown AppKit modal (or the
// injected-wallet fallback) and binds whichever account it yields to the chain adapter.
import { CHAIN_ID, RELOAD_MESSAGE, walletErrorMessage } from './network.js';
import { h } from './dom.js';
const SETTLE_MS = 8000;
const CLOSE_GRACE_MS = 400;
const SESSION_KEY = 'blindfill:connected';

const same = (a, b) => Boolean(a && b) && String(a).toLowerCase() === String(b).toLowerCase();

export function shortAddress(address) {
  return address ? `${address.slice(0, 6)}\u2026${address.slice(-4)}` : '';
}

/**
 * @param {object} options
 * @param {string} [options.projectId] public Reown project id; empty means injected-wallet fallback
 * @param {() => Promise<object>} options.loadChain resolves the chain adapter (web/chain.js)
 * @param {() => Promise<{ createModal(projectId: string): object, network: object }>} [options.loadModal]
 * @param {() => object | undefined} [options.injected] the injected EIP-1193 provider, if any
 */
export function createWallet({ projectId = '', loadChain, loadModal, injected = () => globalThis.window?.ethereum,
  storage = () => globalThis.window?.sessionStorage } = {}) {
  const id = typeof projectId === 'string' ? projectId.trim() : '';
  const mode = id ? 'reown' : 'injected';
  const listeners = new Set();
  let state = { status: 'idle', address: null, message: '' };
  let chain = null;
  let chainPromise = null;
  let kitPromise = null;
  let kit = null;
  let pending = null;
  let disconnecting = false;
  // After a disconnect nothing rebinds on its own, even if AppKit still reports a session, until the
  // user presses Connect again.
  let suppressed = false;
  let closedByRoute = false;
  // The AppKit provider the adapter is bound to; a new provider for the same address needs a rebind.
  let bound = null;
  // Set while reconcile drops a binding it gave up on, so that drop does not queue another reconcile.
  let quiet = false;
  let queue = Promise.resolve();
  const DISCONNECT_WARNING = 'The wallet did not confirm the disconnect. This page has forgotten it and will not reconnect until you press Connect wallet. You can also end the session in the wallet app.';

  function set(patch) {
    state = { ...state, ...patch };
    if (state.status === 'connected' && state.address && !suppressed) {
      try { storage()?.setItem(SESSION_KEY, mode); } catch {}
    }
    for (const fn of listeners) {
      try { fn(state); } catch {}
    }
  }

  const describe = (error) => {
    const walletMessage = walletErrorMessage(error);
    if (walletMessage) return walletMessage;
    try {
      if (typeof chain?.errorMessage === 'function') return chain.errorMessage(error);
    } catch {}
    return String(error?.shortMessage || error?.message || error || 'Wallet request failed').slice(0, 240);
  };

  function getChain() {
    chainPromise ??= Promise.resolve()
      .then(loadChain)
      .then((mod) => {
        chain = mod;
        mod.onWalletChange?.(onChainChange);
        return mod;
      })
      .catch((error) => {
        chainPromise = null;
        throw error;
      });
    return chainPromise;
  }

  function getKit() {
    kitPromise ??= Promise.resolve()
      .then(loadModal)
      .then(({ createModal, network }) => {
        const k = createModal(id);
        kit = k;
        const changed = () => {
          if (!pending) enqueue(reconcile).catch(() => {});
        };
        k.subscribeAccount(changed, 'eip155');
        for (const sub of ['subscribeNetwork', 'subscribeProviders']) {
          try { k[sub]?.(changed); } catch {}
        }
        return { k, network };
      })
      .catch((error) => {
        kitPromise = null;
        throw error;
      });
    return kitPromise;
  }

  /** Serializes adapter binding so account events and clicks never bind two sessions at once. */
  function enqueue(task) {
    const run = queue.then(() => task());
    queue = run.catch(() => {});
    return run;
  }

  function onChainChange({ address }) {
    if (disconnecting || quiet) return;
    if (address) {
      if (!same(address, state.address)) set({ status: 'connected', address, message: '' });
      return;
    }
    // The adapter drops its session on any account or chain event. A live Reown session is re-read
    // without a prompt; an injected wallet needs a fresh click, as before.
    if (kit && !pending) enqueue(reconcile).catch(() => {});
    else if (!pending) set({ status: 'idle', address: null });
  }

  function kitAccount(k) {
    try {
      return k.getAccount('eip155') ?? {};
    } catch {
      return {};
    }
  }

  function kitProvider(k) {
    try {
      return k.getProvider?.('eip155') ?? k.getWalletProvider?.() ?? null;
    } catch {
      return null;
    }
  }

  function kitChainId(k) {
    try {
      return Number(k.getChainId());
    } catch {
      return NaN;
    }
  }

  const kitAddress = (k) => {
    const a = kitAccount(k);
    return a.isConnected ? a.address ?? null : null;
  };

  function unbind(c) {
    bound = null;
    if (c.connectedAddress()) c.disconnectWallet();
  }

  async function reconcile(retries = 3, switchNetwork = false) {
    if (disconnecting || !kit) return;
    const k = kit;
    const c = await getChain();
    if (suppressed) {
      unbind(c);
      return;
    }
    const account = kitAccount(k);
    const address = kitAddress(k);
    if (!address) {
      unbind(c);
      if (account.status !== 'connecting' && account.status !== 'reconnecting') set({ status: 'idle', address: null });
      return;
    }
    if (kitChainId(k) !== CHAIN_ID) {
      unbind(c);
      set({ status: 'idle', address: null, message: 'Your wallet is on another network. Press Connect wallet to switch to BSC testnet (97).' });
      return;
    }
    const provider = kitProvider(k);
    if (!provider) {
      unbind(c);
      const error = new Error('The wallet connection has no provider yet. Try again.');
      set({ status: 'idle', address: null, message: error.message });
      throw error;
    }
    if (same(c.connectedAddress(), address) && bound?.provider === provider) {
      // A background AppKit refresh must not clear the invoice form or a recovery prompt.
      if (state.status !== 'connected' || !same(state.address, address)) {
        set({ status: 'connected', address: c.connectedAddress(), message: '' });
      }
      return;
    }
    // Subscribers (the live desk) must see the old binding end even when the next one has the same
    // address, so anything they started against it is invalidated before the rebind.
    if (state.status === 'connected' || state.address) set({ status: 'connecting', address: null, message: '' });
    // The Reown account, network or provider can change while the adapter binds; bind the current one.
    const moved = () => !same(kitAddress(k), address) || kitProvider(k) !== provider || kitChainId(k) !== CHAIN_ID;
    const giveUp = () => {
      quiet = true;
      try {
        unbind(c);
      } finally {
        quiet = false;
      }
      const error = new Error('The wallet kept changing while connecting. Press Connect wallet to try again.');
      set({ status: 'idle', address: null, message: error.message });
      throw error;
    };
    bound = null;
    let res;
    try {
      res = await c.connectWallet(provider, { requestAccounts: false, address, switchNetwork });
    } catch (error) {
      bound = null;
      if (disconnecting || suppressed) return;
      if (moved()) return retries > 0 ? reconcile(retries - 1) : giveUp();
      set({ status: 'idle', address: null, message: describe(error) });
      throw error;
    }
    if (disconnecting || suppressed) {
      unbind(c);
      return;
    }
    bound = { provider, address: res.address };
    if (moved()) return retries > 0 ? reconcile(retries - 1) : giveUp();
    set({ status: 'connected', address: res.address, message: '' });
  }

  /** Resolves once AppKit has finished restoring any saved session. */
  function settled(k) {
    const busy = () => ['connecting', 'reconnecting'].includes(kitAccount(k).status);
    if (!busy()) return Promise.resolve();
    return new Promise((resolve) => {
      let off = () => {};
      const timer = setTimeout(done, SETTLE_MS);
      function done() {
        clearTimeout(timer);
        off();
        resolve();
      }
      off = k.subscribeAccount(() => { if (!busy()) done(); }, 'eip155');
    });
  }

  /** Opens the modal; true once an account connects, false if the user closes it first. */
  function openAndWait(k) {
    return new Promise((resolve, reject) => {
      let done = false;
      let seenOpen = false;
      let grace = null;
      const offs = [];
      const finish = (fn, value) => {
        if (done) return;
        done = true;
        clearTimeout(grace);
        for (const off of offs) off();
        fn(value);
      };
      offs.push(k.subscribeAccount((a) => {
        if (a?.isConnected && a.address) finish(resolve, true);
      }, 'eip155'));
      offs.push(k.subscribeState((s) => {
        if (s.open) {
          seenOpen = true;
          clearTimeout(grace);
        } else if (seenOpen) {
          // The modal can close a moment before the account state lands.
          clearTimeout(grace);
          grace = setTimeout(() => finish(resolve, Boolean(kitAccount(k).isConnected)), CLOSE_GRACE_MS);
        }
      }));
      Promise.resolve()
        .then(() => k.open({ view: 'Connect' }))
        .catch((error) => finish(reject, error));
    });
  }

  async function connectReown(silent) {
    const { k, network } = await getKit();
    await k.ready?.();
    await settled(k);
    if (silent) {
      await enqueue(reconcile);
      return state.address;
    }
    if (!kitAccount(k).isConnected) {
      // AppKit 1.8 resolves ready() even if its own modal import failed.
      if (typeof document !== 'undefined' && !document.querySelector('w3m-modal')) {
        set({ status: 'idle', address: null, message: RELOAD_MESSAGE });
        return null;
      }
      const connected = await openAndWait(k);
      if (!connected) {
        set({ status: 'idle', address: null, message: closedByRoute ? '' : 'Connection cancelled. Press Connect wallet to try again.' });
        return null;
      }
    }
    if (Number(k.getChainId()) !== CHAIN_ID) await k.switchNetwork(network, { throwOnFailure: true });
    // AppKit can report its default network while the provider is still on another one.
    await enqueue(() => reconcile(3, true));
    return state.address;
  }

  async function connectInjected(silent) {
    const ethereum = injected();
    if (!ethereum) {
      throw new Error('No browser wallet found, and WalletConnect is not configured in this build. Install or enable an EVM wallet.');
    }
    const c = await getChain();
    const res = await enqueue(() => c.connectWallet(ethereum, silent ? { requestAccounts: false } : undefined));
    if (suppressed) {
      unbind(c);
      return null;
    }
    set({ status: 'connected', address: res.address, message: '' });
    return res.address;
  }

  function start(silent) {
    pending ??= (async () => {
      suppressed = false;
      closedByRoute = false;
      set({ status: 'connecting', message: '' });
      try {
        const address = id ? await connectReown(silent) : await connectInjected(silent);
        if (!address && state.status === 'connecting') set({ status: 'idle' });
        return address ?? null;
      } catch (error) {
        const live = chain?.connectedAddress?.() ?? null;
        const message = describe(error);
        set({ status: live ? 'connected' : 'idle', address: live, message: silent && message !== RELOAD_MESSAGE ? '' : message });
        return null;
      }
    })().finally(() => {
      pending = null;
    });
    return pending;
  }

  function restore() {
    if (suppressed || pending || state.address) return;
    try {
      if (storage()?.getItem(SESSION_KEY) === mode) return start(true);
    } catch {}
  }

  /**
   * Forgets the wallet locally first, so nothing can sign while AppKit ends its session. If AppKit
   * refuses, the page stays disconnected and says so; it never rebinds on its own.
   */
  async function disconnect() {
    disconnecting = true;
    suppressed = true;
    try { storage()?.removeItem(SESSION_KEY); } catch {}
    bound = null;
    set({ status: 'idle', address: null, message: '' });
    let message = '';
    try {
      chain?.disconnectWallet?.();
      let k = null;
      if (kitPromise) {
        try {
          ({ k } = await kitPromise);
        } catch {}
      }
      if (k) {
        try {
          await k.disconnect();
        } catch {
          message = DISCONNECT_WARNING;
        }
      }
      await queue;
      const c = chain ?? (chainPromise ? await chainPromise.catch(() => null) : null);
      c?.disconnectWallet?.();
    } finally {
      bound = null;
      disconnecting = false;
      set({ status: 'idle', address: null, message });
    }
  }

  return {
    connect: () => start(false),
    restore,
    disconnect,
    /** Closes the Reown modal if it is open; safe any time, including before the kit loads. */
    closeModal() {
      if (pending) closedByRoute = true;
      try {
        kit?.close?.()?.catch?.(() => {});
      } catch {}
    },
    get state() {
      return state;
    },
    /** True when a connect attempt can open something: the Reown modal or an injected wallet. */
    available: () => Boolean(id) || Boolean(injected()),
    usesReown: () => Boolean(id),
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/** Header button: Connect wallet when idle; the short address, which opens the live desk, when connected. */
export function mountWalletButton(wallet, { button, label, message, onReveal }) {
  let hideTimer = null;

  function render(s) {
    const connected = s.status === 'connected' && s.address;
    button.dataset.state = connected ? 'connected' : s.status;
    button.setAttribute('aria-busy', String(s.status === 'connecting'));
    if (connected) {
      const short = shortAddress(s.address);
      label.textContent = short;
      button.title = s.address;
      button.setAttribute('aria-label', `Wallet ${short} connected. Open the live desk`);
    } else {
      label.replaceChildren(s.status === 'connecting' ? 'Connecting\u2026' : 'Connect', ...(s.status === 'connecting' ? [] : [Object.assign(document.createElement('span'), { className: 'wb-wide', textContent: ' wallet' })]));
      button.removeAttribute('title');
      button.setAttribute('aria-label', s.status === 'connecting' ? 'Connecting wallet' : 'Connect wallet');
    }
    clearTimeout(hideTimer);
    message.textContent = s.message || '';
    message.hidden = !s.message;
    if (s.message === RELOAD_MESSAGE) {
      message.append(h('span', { class: 'wallet-recovery' },
        h('button', { type: 'button', class: 'btn btn-primary', text: 'Reload page', onclick: () => location.reload() }),
        h('button', { type: 'button', class: 'btn', text: 'Dismiss', onclick: () => { message.hidden = true; button.focus(); } })));
    } else if (s.message) hideTimer = setTimeout(() => { message.hidden = true; }, 9000);
  }

  button.addEventListener('click', () => {
    message.hidden = true;
    const s = wallet.state;
    if (s.status === 'connected' && s.address) onReveal?.();
    else wallet.connect();
  });
  wallet.subscribe(render);
  render(wallet.state);
}
