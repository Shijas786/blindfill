// Wallet connection for the header and the live desk. One controller owns the Reown AppKit modal (or the
// injected-wallet fallback) and binds whichever account it yields to the chain adapter.
const CHAIN_ID = 97;
const SETTLE_MS = 8000;
const CLOSE_GRACE_MS = 400;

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
export function createWallet({ projectId = '', loadChain, loadModal, injected = () => globalThis.window?.ethereum } = {}) {
  const id = typeof projectId === 'string' ? projectId.trim() : '';
  const listeners = new Set();
  let state = { status: 'idle', address: null, message: '' };
  let chain = null;
  let chainPromise = null;
  let kitPromise = null;
  let kit = null;
  let pending = null;
  let disconnecting = false;
  let queue = Promise.resolve();

  function set(patch) {
    state = { ...state, ...patch };
    for (const fn of listeners) {
      try { fn(state); } catch {}
    }
  }

  const describe = (error) => {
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
        k.subscribeAccount(() => {
          if (!pending) enqueue(reconcile).catch(() => {});
        }, 'eip155');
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
    const run = queue.then(task);
    queue = run.catch(() => {});
    return run;
  }

  function onChainChange({ address }) {
    if (disconnecting) return;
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

  async function reconcile() {
    if (disconnecting || !kit) return;
    const k = kit;
    const c = await getChain();
    const account = kitAccount(k);
    const address = account.isConnected ? account.address : null;
    if (!address) {
      if (c.connectedAddress()) c.disconnectWallet();
      if (account.status !== 'connecting' && account.status !== 'reconnecting') set({ status: 'idle', address: null });
      return;
    }
    if (same(c.connectedAddress(), address)) {
      set({ status: 'connected', address: c.connectedAddress(), message: '' });
      return;
    }
    if (Number(k.getChainId()) !== CHAIN_ID) {
      if (c.connectedAddress()) c.disconnectWallet();
      set({ status: 'idle', address: null, message: 'Your wallet is on another network. Press Connect wallet to switch to BSC testnet (97).' });
      return;
    }
    const provider = k.getProvider?.('eip155') ?? k.getWalletProvider?.();
    if (!provider) {
      if (c.connectedAddress()) c.disconnectWallet();
      const error = new Error('The wallet connection has no provider yet. Try again.');
      set({ status: 'idle', address: null, message: error.message });
      throw error;
    }
    try {
      const res = await c.connectWallet(provider, { requestAccounts: false, address });
      if (disconnecting) return;
      // The Reown account can change while the adapter binds; bind the current one instead.
      if (!same(kitAccount(k).isConnected ? kitAccount(k).address : null, address)) return reconcile();
      set({ status: 'connected', address: res.address, message: '' });
    } catch (error) {
      set({ status: 'idle', address: null, message: describe(error) });
      throw error;
    }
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

  async function connectReown() {
    const { k, network } = await getKit();
    await k.ready?.();
    await settled(k);
    if (!kitAccount(k).isConnected) {
      const connected = await openAndWait(k);
      if (!connected) {
        set({ status: 'idle', address: null, message: 'Connection cancelled. Press Connect wallet to try again.' });
        return null;
      }
    }
    if (Number(k.getChainId()) !== CHAIN_ID) await k.switchNetwork(network, { throwOnFailure: true });
    await enqueue(reconcile);
    return state.address;
  }

  async function connectInjected() {
    const ethereum = injected();
    if (!ethereum) {
      throw new Error('No browser wallet found, and WalletConnect is not configured in this build. Install or enable an EVM wallet.');
    }
    const c = await getChain();
    const res = await enqueue(() => c.connectWallet(ethereum));
    set({ status: 'connected', address: res.address, message: '' });
    return res.address;
  }

  function connect() {
    pending ??= (async () => {
      set({ status: 'connecting', message: '' });
      try {
        const address = id ? await connectReown() : await connectInjected();
        if (!address && state.status === 'connecting') set({ status: 'idle' });
        return address ?? null;
      } catch (error) {
        const live = chain?.connectedAddress?.() ?? null;
        set({ status: live ? 'connected' : 'idle', address: live, message: describe(error) });
        return null;
      }
    })().finally(() => {
      pending = null;
    });
    return pending;
  }

  async function disconnect() {
    disconnecting = true;
    set({ status: 'idle', address: null, message: '' });
    try {
      if (kitPromise) {
        try {
          const { k } = await kitPromise;
          await k.disconnect();
        } catch {}
      }
      await queue;
      chain?.disconnectWallet?.();
    } finally {
      disconnecting = false;
      set({ status: 'idle', address: null });
    }
  }

  return {
    connect,
    disconnect,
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
    if (s.message) hideTimer = setTimeout(() => { message.hidden = true; }, 9000);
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
