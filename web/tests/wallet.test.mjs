import test from 'node:test';
import assert from 'node:assert/strict';
import { createWallet, shortAddress } from '../js/wallet.js';

const A = '0x1111111111111111111111111111111111111111';
const B = '0x2222222222222222222222222222222222222222';
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** Test double for the AppKit surface wallet.js uses. */
function fakeKit({ address = null, chainId = 97, status = 'disconnected' } = {}) {
  const accountSubs = new Set();
  const stateSubs = new Set();
  const kit = {
    account: { isConnected: Boolean(address), address: address ?? undefined, status: address ? 'connected' : status },
    chainId,
    opens: 0,
    switches: 0,
    disconnects: 0,
    closes: 0,
    provider: { kind: 'reown-provider' },
    ready: async () => {},
    getAccount: () => kit.account,
    getChainId: () => kit.chainId,
    getProvider: () => kit.provider,
    subscribeAccount(fn) { accountSubs.add(fn); return () => accountSubs.delete(fn); },
    subscribeState(fn) { stateSubs.add(fn); return () => stateSubs.delete(fn); },
    async open() { kit.opens++; for (const fn of [...stateSubs]) fn({ open: true }); },
    async switchNetwork() { kit.switches++; kit.chainId = 97; },
    async disconnect() { kit.disconnects++; kit.setAccount(null); },
    async close() { kit.closes++; },
    setAccount(addr) {
      kit.account = { isConnected: Boolean(addr), address: addr ?? undefined, status: addr ? 'connected' : 'disconnected' };
      for (const fn of [...accountSubs]) fn(kit.account);
    },
    closeModal() { for (const fn of [...stateSubs]) fn({ open: false }); },
  };
  return kit;
}

/** Test double for the chain.js wallet surface. */
function fakeChain(kit) {
  const listeners = new Set();
  const chain = {
    address: null,
    calls: [],
    fail: null,
    async connectWallet(provider, opts = {}) {
      chain.calls.push({ provider, opts });
      if (chain.fail) { chain.address = null; throw chain.fail; }
      chain.address = opts.address ?? provider.address;
      return { address: chain.address, chainId: 97 };
    },
    connectedAddress: () => chain.address,
    disconnectWallet() { chain.address = null; for (const fn of listeners) fn({ address: null }); },
    onWalletChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    errorMessage: (e) => (e?.code === 4001 ? 'Request rejected in the wallet.' : String(e?.message ?? e)),
    /** Mimics the adapter dropping its session on an accountsChanged event. */
    accountsChanged() { chain.address = null; for (const fn of listeners) fn({ address: null }); },
  };
  return chain;
}

function setup({ projectId = 'test-project', kit = fakeKit(), injected, storage } = {}) {
  const chain = fakeChain(kit);
  const loads = { modal: 0, chain: 0, created: [] };
  const wallet = createWallet({
    projectId,
    storage,
    loadChain: async () => { loads.chain++; return chain; },
    loadModal: async () => {
      loads.modal++;
      return { network: { id: 97 }, createModal: (id) => { loads.created.push(id); return kit; } };
    },
    injected: () => injected,
  });
  return { wallet, kit, chain, loads };
}

test('shortAddress keeps the head and tail', () => {
  assert.equal(shortAddress(A), '0x1111\u20261111');
  assert.equal(shortAddress(null), '');
});

test('ethers RPC errors explain how to recover without showing raw payloads', async () => {
  const { errorMessage } = await import('../chain.js');
  const wrapped = code => ({ shortMessage: 'could not coalesce error', info: { error: { data: { originalError: { code } } } } });
  assert.match(errorMessage(wrapped('4100')), /reconnect on BSC testnet/);
  assert.match(errorMessage(wrapped(4001)), /rejected/);
  assert.match(errorMessage(wrapped(-32002)), /already open/);
  assert.match(errorMessage(wrapped(-32603)), /Check the activity/);
  assert.match(errorMessage('could not coalesce error'), /Check the activity/);
  const { wallet, kit } = setup();
  kit.ready = async () => { throw wrapped(4100); };
  await wallet.connect();
  assert.match(wallet.state.message, /reconnect on BSC testnet/);
});

test('stale wallet bundles offer reload instead of a chunk URL, even on session restore', async t => {
  const storage = tab();
  await setup({ storage, kit: fakeKit({ address: A }) }).wallet.connect();
  for (const message of [
    'Failed to fetch dynamically imported module: https://example.org/assets/reown-old.js',
    'error loading dynamically imported module: https://example.org/assets/chain-old.js',
    'Importing a module script failed.',
  ]) {
    const wallet = createWallet({
      projectId: 'test', storage,
      loadModal: async () => { throw new TypeError(message); },
    });
    await wallet.restore();
    assert.match(wallet.state.message, /reload this page/i);
    await wallet.connect();
    assert.doesNotMatch(wallet.state.message, /module|https:|\.js/);
    assert.match(wallet.state.message, /reload this page/i);
    assert.equal(wallet.state.status, 'idle');
  }
  const { wallet, kit } = setup();
  kit.ready = async () => { throw new Error('Failed to fetch'); };
  await wallet.connect();
  assert.doesNotMatch(wallet.state.message, /reload this page/i);

  const missingModal = setup();
  const saved = globalThis.document;
  globalThis.document = { querySelector: () => null };
  t.after(() => { if (saved) globalThis.document = saved; else delete globalThis.document; });
  assert.equal(await missingModal.wallet.connect(), null);
  assert.equal(missingModal.kit.opens, 0);
  assert.match(missingModal.wallet.state.message, /reload this page/i);
});

test('a MetaMask 4100 survives ethers wrapping and renewal never resends a transaction', async (t) => {
  const chain = await import('../chain.js');
  t.after(() => chain.disconnectWallet());
  const provider = liveWallet([A], {
    eth_sendTransaction() { throw Object.assign(new Error('Unauthorized'), { code: 4100 }); },
  });
  provider.isMetaMask = true;
  const request = provider.request;
  let renewals = 0;
  provider.request = async args => {
    if (args.method !== 'wallet_requestPermissions') return request(args);
    assert.deepEqual(args.params, [{ eth_accounts: {} }]);
    renewals++;
    return [];
  };
  await chain.connectWallet(provider, { requestAccounts: false, address: A });
  await assert.rejects(chain.authorize(), e => chain.canRenewAccess(e) && /reconnect/.test(e.message));
  await assert.rejects(chain.renewAccess(() => false), /view changed/);
  assert.equal(renewals, 0);
  await chain.renewAccess(() => true);
  assert.equal(renewals, 1);
  assert.equal(provider.counts.eth_sendTransaction, 1);
});

function tab() {
  const store = new Map();
  return () => ({ setItem: store.set.bind(store), getItem: store.get.bind(store), removeItem: store.delete.bind(store) });
}

test('reload restores a Reown session without opening the modal, but not after Disconnect', async () => {
  const storage = tab();
  const reload = (chainId = 97) => setup({ storage, kit: fakeKit({ address: A, chainId }) });
  const first = reload();
  await first.wallet.restore();
  assert.equal(first.loads.modal, 0);
  await first.wallet.connect();
  const offNetwork = reload(56);
  await offNetwork.wallet.restore();
  assert.equal(offNetwork.kit.switches, 0);
  assert.equal(offNetwork.chain.calls.length, 0);
  const second = reload();
  assert.equal(await second.wallet.restore(), A);
  assert.equal(second.kit.opens, 0);
  assert.deepEqual(second.chain.calls[0].opts, { requestAccounts: false, address: A, switchNetwork: false });
  second.kit.disconnect = async () => { throw new Error('failed'); };
  await second.wallet.disconnect();
  const third = reload();
  await third.wallet.restore();
  assert.equal(third.loads.modal, 0);
  assert.equal(third.wallet.state.address, null);
});

test('Connect repairs an off-network restore even when Reown already reports chain 97', async t => {
  const chain = await import('../chain.js');
  t.after(() => chain.disconnectWallet());
  const kit = fakeKit({ address: A });
  const provider = kit.provider = liveWallet([A]);
  const request = provider.request;
  provider.request = async args => {
    if (args.method !== 'wallet_switchEthereumChain') return request(args);
    provider.methods.push(args.method);
    provider.chainId = args.params[0].chainId;
    provider.emit('chainChanged', provider.chainId);
    return null;
  };
  const storage = tab();
  const reload = () => createWallet({
    projectId: 'test', loadChain: async () => ({ ...chain, onWalletChange: undefined }), storage,
    loadModal: async () => ({ createModal: () => kit, network: { id: 97 } }),
  });
  assert.equal(await reload().connect(), A);
  chain.disconnectWallet();
  provider.chainId = '0x1';
  const wallet = reload();
  assert.equal(await wallet.restore(), null);
  assert.equal(provider.chainId, '0x1');
  assert.equal(await wallet.connect(), A);
  assert.equal(provider.chainId, '0x61');
  assert.equal(provider.methods.filter(m => m === 'wallet_switchEthereumChain').length, 1);
  assert.ok(!provider.methods.includes('eth_requestAccounts'));
});

test('an injected wallet restores only with a valid grant and BSC testnet', async t => {
  const chain = await import('../chain.js');
  t.after(() => chain.disconnectWallet());
  const provider = liveWallet([A]);
  const storage = tab();
  const reload = () => createWallet({ storage, loadChain: async () => chain, injected: () => provider });
  assert.equal(await reload().connect(), A);
  for (const [accounts, chainId, result] of [[[A], '0x1', null], [[], '0x61', null], [[A], '0x61', A]]) {
    chain.disconnectWallet();
    provider.methods.length = 0;
    provider.chainId = chainId;
    provider.accounts = accounts;
    assert.equal(await reload().restore(), result);
    assert.equal(chain.connectedAddress(), result);
    assert.ok(provider.methods.every(m => ['eth_accounts', 'eth_chainId'].includes(m)));
  }
});

test('nothing loads until connect is pressed', async () => {
  const { loads, wallet } = setup();
  await tick();
  assert.equal(loads.modal, 0);
  assert.equal(loads.chain, 0);
  assert.equal(wallet.state.status, 'idle');
});

test('connect opens the modal once and binds with eth_accounts', async () => {
  const { wallet, kit, chain, loads } = setup();
  const p1 = wallet.connect();
  const p2 = wallet.connect();
  assert.equal(p1, p2, 'a second click joins the pending attempt');
  await tick();
  assert.equal(kit.opens, 1);
  assert.equal(wallet.state.status, 'connecting');
  kit.setAccount(A);
  kit.closeModal();
  assert.equal(await p1, A);
  assert.deepEqual(loads.created, ['test-project']);
  assert.equal(chain.calls.length, 1);
  assert.equal(chain.calls[0].provider, kit.provider);
  assert.deepEqual(chain.calls[0].opts, { requestAccounts: false, address: A, switchNetwork: true });
  assert.equal(wallet.state.status, 'connected');
  assert.equal(wallet.state.address, A);
});

test('closeModal asks AppKit to close, and is a no-op before the kit loads', async () => {
  const { wallet, kit } = setup();
  wallet.closeModal();
  assert.equal(kit.closes, 0, 'no kit yet, nothing to close');
  const p = wallet.connect();
  await tick();
  wallet.closeModal();
  assert.equal(kit.closes, 1, 'the kit close method runs exactly once');
  kit.setAccount(A);
  kit.closeModal();
  assert.equal(await p, A);
  assert.equal(wallet.state.status, 'connected');
});

test('closing the modal on navigation shows no cancellation notice', async () => {
  const { wallet, kit } = setup();
  const p = wallet.connect();
  await tick();
  wallet.closeModal();
  kit.closeModal();
  assert.equal(await p, null);
  assert.equal(wallet.state.status, 'idle');
  assert.equal(wallet.state.message, '');

  const retry = wallet.connect();
  await tick();
  kit.closeModal();
  assert.equal(await retry, null);
  assert.match(wallet.state.message, /cancelled/i, 'a later user dismissal still explains itself');
});

test('dismissing the modal resolves without connecting, and retry opens it again', async () => {
  const { wallet, kit, chain, loads } = setup();
  const p = wallet.connect();
  await tick();
  kit.closeModal();
  assert.equal(await p, null);
  assert.equal(wallet.state.status, 'idle');
  assert.match(wallet.state.message, /cancelled/i);
  assert.equal(chain.calls.length, 0);

  const retry = wallet.connect();
  await tick();
  assert.equal(kit.opens, 2);
  assert.equal(loads.modal, 1, 'the modal is created once');
  kit.setAccount(A);
  assert.equal(await retry, A);
  assert.equal(wallet.state.message, '');
});

test('a restored Reown session binds on click without opening the modal', async () => {
  const kit = fakeKit({ address: A });
  const { wallet, chain } = setup({ kit });
  assert.equal(await wallet.connect(), A);
  assert.equal(kit.opens, 0);
  assert.deepEqual(chain.calls[0].opts, { requestAccounts: false, address: A, switchNetwork: true });
});

test('a restored session on another chain is switched to 97 first', async () => {
  const kit = fakeKit({ address: A, chainId: 56 });
  const { wallet, chain } = setup({ kit });
  assert.equal(await wallet.connect(), A);
  assert.equal(kit.switches, 1);
  assert.equal(chain.calls.length, 1);
});

test('account changes rebind without a prompt', async () => {
  const kit = fakeKit({ address: A });
  const { wallet, chain } = setup({ kit });
  await wallet.connect();
  const updates = [];
  wallet.subscribe(state => updates.push(state.address));
  kit.setAccount(A);
  await tick(10);
  assert.deepEqual(updates, [], 'an unchanged binding must not reset the live desk');
  chain.accountsChanged();
  kit.setAccount(B);
  await tick(10);
  assert.equal(wallet.state.address, B);
  assert.equal(chain.address, B);
  assert.equal(updates.at(-1), B);
  assert.equal(kit.opens, 0);
  assert.ok(chain.calls.every((c) => c.opts.requestAccounts === false));
});

test('a wallet-side network change does not prompt; it asks for a click', async () => {
  const kit = fakeKit({ address: A });
  const { wallet, chain } = setup({ kit });
  await wallet.connect();
  kit.chainId = 56;
  chain.accountsChanged();
  await tick(10);
  assert.equal(wallet.state.status, 'idle');
  assert.match(wallet.state.message, /another network/);
  assert.equal(kit.switches, 0);
  assert.equal(chain.calls.length, 1);
});

test('disconnect ends both sessions and does not rebind', async () => {
  const kit = fakeKit({ address: A });
  const { wallet, chain } = setup({ kit });
  await wallet.connect();
  const seen = [];
  wallet.subscribe((s) => seen.push(s.status));
  await wallet.disconnect();
  await tick(10);
  assert.equal(kit.disconnects, 1);
  assert.equal(chain.address, null);
  assert.equal(wallet.state.status, 'idle');
  assert.equal(wallet.state.address, null);
  assert.equal(chain.calls.length, 1, 'no rebind after disconnect');
  assert.ok(!seen.includes('connected'));
});

test('adapter errors surface as messages, not success', async () => {
  const kit = fakeKit({ address: A });
  const { wallet, chain } = setup({ kit });
  chain.fail = Object.assign(new Error('rejected'), { code: 4001 });
  assert.equal(await wallet.connect(), null);
  assert.equal(wallet.state.status, 'idle');
  assert.equal(wallet.state.address, null);
  assert.equal(wallet.state.message, 'Request rejected in the wallet.');
  chain.fail = null;
  assert.equal(await wallet.connect(), A);
});

test('without a project id it falls back to the injected wallet with eth_requestAccounts', async () => {
  const injected = { address: A };
  const { wallet, chain, loads } = setup({ projectId: '', injected });
  assert.equal(wallet.usesReown(), false);
  assert.equal(wallet.available(), true);
  assert.equal(await wallet.connect(), A);
  assert.equal(loads.modal, 0);
  assert.equal(chain.calls[0].provider, injected);
  assert.deepEqual(chain.calls[0].opts, {});
  chain.accountsChanged();
  assert.equal(wallet.state.status, 'idle', 'an injected account change needs a fresh connect');
});

test('without a project id or injected wallet it explains and loads nothing', async () => {
  const { wallet, loads } = setup({ projectId: '  ' });
  assert.equal(wallet.available(), false);
  assert.equal(await wallet.connect(), null);
  assert.match(wallet.state.message, /No browser wallet found/);
  assert.equal(loads.modal, 0);
  assert.equal(loads.chain, 0);
});

test('chain.js binds a preconnected provider with eth_accounts, never eth_requestAccounts', async () => {
  const { connectWallet } = await import('../chain.js');
  const methods = [];
  const provider = { request: async ({ method }) => { methods.push(method); return method === 'eth_accounts' ? [] : '0x61'; } };
  await assert.rejects(connectWallet(provider, { requestAccounts: false }), /did not share an account/);
  assert.deepEqual(methods, ['eth_accounts']);
});

/** EIP-1193 double for a wallet already on chain 97 that exposes `accounts` via eth_accounts. */
function fakeEip1193(accounts) {
  const p = {
    accounts,
    methods: [],
    sent: [],
    listeners: {},
    async request({ method, params }) {
      p.methods.push(method);
      switch (method) {
        case 'eth_accounts': return [...p.accounts];
        case 'eth_chainId': return '0x61';
        case 'eth_estimateGas': return '0x5208';
        case 'eth_blockNumber': return '0x1';
        case 'eth_sendTransaction':
          p.sent.push(params[0]);
          throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
        default: throw new Error(`unexpected ${method}`);
      }
    },
    on(event, fn) { (p.listeners[event] ??= new Set()).add(fn); },
    removeListener(event, fn) { p.listeners[event]?.delete(fn); },
  };
  return p;
}

test('Reown selecting B of eth_accounts [A, B] binds and signs with B, never A', async () => {
  const chain = await import('../chain.js');
  try {
    const provider = fakeEip1193([A, B.toUpperCase().replace('0X', '0x')]);
    const kit = fakeKit({ address: B });
    kit.provider = provider;
    const wallet = createWallet({
      projectId: 'test-project',
      loadChain: async () => chain,
      loadModal: async () => ({ network: { id: 97 }, createModal: () => kit }),
    });
    assert.equal(await wallet.connect(), B);
    assert.equal(chain.connectedAddress(), B);
    assert.ok(!provider.methods.includes('eth_requestAccounts'));
    assert.ok(!provider.methods.includes('wallet_switchEthereumChain'));
    await assert.rejects(chain.claimUsdc());
    assert.equal(provider.sent.length, 1);
    assert.equal(provider.sent[0].from.toLowerCase(), B.toLowerCase());
    await wallet.disconnect();
  } finally {
    chain.disconnectWallet();
  }
});

test('chain.js rejects a selected account the wallet does not expose and drops the old signer', async () => {
  const chain = await import('../chain.js');
  try {
    const provider = fakeEip1193([A, B]);
    assert.deepEqual(await chain.connectWallet(provider, { requestAccounts: false, address: A.toUpperCase().replace('0X', '0x') }), { address: A, chainId: 97 });
    assert.equal(provider.listeners.accountsChanged.size, 1);
    provider.accounts = [A];
    await assert.rejects(chain.connectWallet(provider, { requestAccounts: false, address: B }), /selected account is not available/);
    assert.equal(chain.connectedAddress(), null, 'no fallback to A and no stale signer');
    assert.equal(provider.listeners.accountsChanged.size, 0);
    await assert.rejects(chain.claimUsdc(), /Connect a wallet first/);
    assert.equal(provider.sent.length, 0);
    assert.ok(!provider.methods.includes('eth_requestAccounts'));
  } finally {
    chain.disconnectWallet();
  }
});

test('a failed rebind leaves the wallet idle instead of showing the old account', async () => {
  const kit = fakeKit({ address: A });
  const { wallet, chain } = setup({ kit });
  await wallet.connect();
  chain.fail = new Error('The selected account is not available in the wallet.');
  chain.accountsChanged();
  kit.setAccount(B);
  await tick(10);
  assert.equal(wallet.state.status, 'idle');
  assert.equal(wallet.state.address, null);
  assert.equal(chain.address, null);
  assert.equal(chain.calls.at(-1).opts.address, B);
  assert.equal(kit.opens, 0);
});

test('an account switch during binding rebinds to the newest Reown account', async () => {
  const kit = fakeKit({ address: A });
  const { wallet, chain } = setup({ kit });
  const bind = chain.connectWallet;
  let first = true;
  chain.connectWallet = async (provider, opts) => {
    const res = await bind(provider, opts);
    if (first) { first = false; kit.account = { isConnected: true, address: B, status: 'connected' }; }
    return res;
  };
  assert.equal(await wallet.connect(), B);
  assert.equal(chain.address, B);
  assert.deepEqual(chain.calls.map((c) => c.opts.address), [A, B]);
});

/** EIP-1193 double with per-method hooks that can switch accounts or chains mid-request. */
function liveWallet(accounts, hooks = {}) {
  const p = {
    accounts: [...accounts],
    chainId: '0x61',
    methods: [],
    sent: [],
    signed: [],
    counts: {},
    listeners: {},
    async request({ method, params }) {
      p.methods.push(method);
      p.counts[method] = (p.counts[method] ?? 0) + 1;
      await hooks[method]?.(p, p.counts[method], params);
      switch (method) {
        case 'eth_requestAccounts':
        case 'eth_accounts': return [...p.accounts];
        case 'eth_chainId': return p.chainId;
        case 'eth_estimateGas': return '0x5208';
        case 'eth_blockNumber': return '0x1';
        case 'eth_call': return p.call ? p.call(params[0]) : `0x${'00'.repeat(32)}`;
        case 'eth_sendTransaction':
          p.sent.push(params[0]);
          throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
        case 'eth_signTypedData_v4':
          p.signed.push(params[0]);
          return `0x${'11'.repeat(65)}`;
        default: throw new Error(`unexpected ${method}`);
      }
    },
    emit(event, value) { for (const fn of [...(p.listeners[event] ?? [])]) fn(value); },
    count: (event) => p.listeners[event]?.size ?? 0,
    on(event, fn) { (p.listeners[event] ??= new Set()).add(fn); },
    removeListener(event, fn) { p.listeners[event]?.delete(fn); },
  };
  return p;
}

const noListeners = (p) => ['accountsChanged', 'chainChanged', 'disconnect'].every((e) => p.count(e) === 0);

test('chain.js: an account switch announced while the signer lookup resolves aborts the bind', async () => {
  const chain = await import('../chain.js');
  try {
    // The 2nd eth_accounts is ethers resolving getSigner(A).
    const provider = liveWallet([A, B], {
      eth_accounts: (p, n) => { if (n === 2) { p.accounts = [B]; p.emit('accountsChanged', [B]); } },
    });
    await assert.rejects(chain.connectWallet(provider, { requestAccounts: false, address: A }), /changed/);
    assert.equal(chain.connectedAddress(), null);
    assert.ok(!provider.methods.includes('eth_requestAccounts'), 'the ethers fallback prompt never reaches the wallet');
    assert.ok(noListeners(provider), 'no listeners leak from the aborted bind');
    await assert.rejects(chain.claimUsdc(), /Connect a wallet first/);
    assert.equal(provider.sent.length, 0);
  } finally {
    chain.disconnectWallet();
  }
});

test('chain.js: a silent account switch during the signer lookup is caught by the final re-check', async () => {
  const chain = await import('../chain.js');
  try {
    const provider = liveWallet([A], { eth_accounts: (p, n) => { if (n === 2) p.accounts = [B]; } });
    await assert.rejects(chain.connectWallet(provider), /account changed/);
    assert.equal(chain.connectedAddress(), null);
    assert.ok(noListeners(provider));
  } finally {
    chain.disconnectWallet();
  }
});

test('chain.js: a chain change away from 97 during bind aborts it; the switch to 97 itself does not', async () => {
  const chain = await import('../chain.js');
  try {
    const away = liveWallet([A], { eth_accounts: (p, n) => { if (n === 2) { p.chainId = '0x38'; p.emit('chainChanged', '0x38'); } } });
    await assert.rejects(chain.connectWallet(away, { requestAccounts: false, address: A }));
    assert.equal(chain.connectedAddress(), null);
    assert.ok(noListeners(away));

    const to97 = liveWallet([A], { eth_accounts: (p, n) => { if (n === 2) p.emit('chainChanged', '0x61'); } });
    assert.deepEqual(await chain.connectWallet(to97, { requestAccounts: false, address: A }), { address: A, chainId: 97 });
    to97.emit('disconnect', { code: 4900 });
    assert.equal(chain.connectedAddress(), null, 'a provider disconnect event ends the binding');
    assert.ok(noListeners(to97));
  } finally {
    chain.disconnectWallet();
  }
});

for (const [name, change] of [
  ['an announced account switch', (p) => { p.accounts = [B]; p.emit('accountsChanged', [B]); }],
  ['a silent account switch', (p) => { p.accounts = [B]; }],
  ['a silent chain switch', (p) => { p.chainId = '0x38'; }],
]) {
  test(`chain.js: ${name} from A to B during estimateGas never prompts`, async () => {
    const chain = await import('../chain.js');
    try {
      const provider = liveWallet([A, B], { eth_estimateGas: change });
      await chain.connectWallet(provider, { requestAccounts: false, address: A });
      await assert.rejects(chain.claimUsdc(), /changed|no longer|network/i);
      assert.equal(provider.sent.length, 0, 'no stale eth_sendTransaction');
      assert.ok(provider.methods.includes('eth_estimateGas'));
      assert.equal(chain.connectedAddress(), null, 'the stale binding is dropped');
      await assert.rejects(chain.claimUsdc(), /Connect a wallet first/);
    } finally {
      chain.disconnectWallet();
    }
  });
}

test('chain.js: AppKit selecting the non-first account still signs as that account after the guard', async () => {
  const chain = await import('../chain.js');
  try {
    const provider = liveWallet([A, B]);
    await chain.connectWallet(provider, { requestAccounts: false, address: B });
    await assert.rejects(chain.claimUsdc(), /rejected/);
    assert.equal(provider.sent.length, 1);
    assert.equal(provider.sent[0].from.toLowerCase(), B.toLowerCase());
  } finally {
    chain.disconnectWallet();
  }
});

test('chain.js: claimUsdc retries with explicit gasLimit when wallet eth_estimateGas returns missing revert data', async () => {
  const chain = await import('../chain.js');
  try {
    const provider = liveWallet([A], {
      eth_estimateGas: () => {
        const err = new Error('execution reverted');
        err.code = -32000;
        throw err;
      },
    });
    await chain.connectWallet(provider, { requestAccounts: false, address: A });
    await assert.rejects(chain.claimUsdc(), /rejected/);
    assert.equal(provider.sent.length, 1, 'sends transaction after fallback gasLimit');
    assert.ok(BigInt(provider.sent[0].gas) >= 700_000n, 'uses safe fallback gasLimit');
    const msg = chain.errorMessage({ code: 'CALL_EXCEPTION', action: 'estimateGas', data: null, shortMessage: 'missing revert data' });
    assert.match(msg, /BSC testnet \(97\)/);
    assert.doesNotMatch(msg, /missing revert data/i);
  } finally {
    chain.disconnectWallet();
  }
});

test('chain.js: a private read started for A never returns after a rebind to B', async () => {
  const chain = await import('../chain.js');
  try {
    const second = liveWallet([B]);
    let rebind = null;
    const first = liveWallet([A], {
      eth_call: async (p, n) => {
        if (n === 1) {
          rebind = chain.connectWallet(second, { requestAccounts: false, address: B });
          await rebind;
        }
      },
    });
    await chain.connectWallet(first, { requestAccounts: false, address: A });
    await assert.rejects(chain.readMyBalance(), /changed/);
    await rebind;
    assert.equal(chain.connectedAddress(), B);
    assert.deepEqual(await chain.readMyBalance(), 0n, 'the new binding reads normally');
  } finally {
    chain.disconnectWallet();
  }
});

test('chain.js: a silent switch during a private read is refused before decryption', async () => {
  const chain = await import('../chain.js');
  try {
    const provider = liveWallet([A], { eth_call: (p) => { p.accounts = [B]; } });
    await chain.connectWallet(provider, { requestAccounts: false, address: A });
    await assert.rejects(chain.readMyBalance(), /changed/);
    assert.equal(chain.connectedAddress(), null);
  } finally {
    chain.disconnectWallet();
  }
});

test('guardProvider re-checks typed-data and other signing requests at the wallet boundary', async () => {
  const { guardProvider } = await import('../js/network.js');
  let current = true;
  let stale = 0;
  const inner = liveWallet([A, B]);
  const guarded = guardProvider(inner, { address: B, pinned: true, isCurrent: () => current, onStale: () => { stale++; } });
  const typed = (addr) => guarded.request({ method: 'eth_signTypedData_v4', params: [addr, '{}'] });

  assert.match(await typed(B), /^0x11/);
  assert.equal(inner.signed.length, 1, 'a current, matching request goes through');
  await assert.rejects(typed(A), /different account/);
  inner.accounts = [A];
  await assert.rejects(typed(B), /changed/);
  assert.equal(stale, 1);
  inner.accounts = [A, B];
  inner.chainId = '0x38';
  await assert.rejects(typed(B), /BSC testnet/);
  inner.chainId = '0x61';
  current = false;
  const before = inner.methods.length;
  await assert.rejects(typed(B), /changed/);
  assert.equal(inner.methods.length, before, 'a superseded binding never reaches the wallet');
  assert.equal(inner.signed.length, 1);
  assert.deepEqual(await guarded.request({ method: 'eth_accounts' }), [A, B], 'reads pass through');
});

// ------------------------------------------------------------ view-bound invoice actions

const staleView = (e) => e?.code === 'STALE_VIEW' && /invoice view changed/.test(e.message);

for (const action of ['close', 'expire']) {
  test(`chain.js: ${action} invoice refuses at eth_sendTransaction when the view goes stale during gas estimation`, async () => {
    const chain = await import('../chain.js');
    const fn = action === 'close' ? chain.closeQuotes : chain.expireInvoice;
    try {
      let current7 = true;
      const provider = liveWallet([A], { eth_estimateGas: (p, n) => { if (n === 1) current7 = false; } });
      await chain.connectWallet(provider, { requestAccounts: false, address: A });
      await assert.rejects(fn('7', { viewCurrent: () => current7 }), staleView);
      assert.equal(provider.sent.length, 0, 'no wallet prompt for the stale order');
      assert.ok(provider.methods.includes('eth_estimateGas'));
      assert.equal(chain.connectedAddress(), A, 'a stale view does not drop the wallet binding');

      await assert.rejects(fn('8', { viewCurrent: () => true }), /rejected/);
      assert.equal(provider.sent.length, 1, 'another order still reaches the wallet');
      await assert.rejects(fn('9'), /rejected/);
      assert.equal(provider.sent.length, 2, 'old callers without viewCurrent still send');
      assert.ok(provider.sent.every((tx) => tx.from.toLowerCase() === A.toLowerCase()));
    } finally {
      chain.disconnectWallet();
    }
  });
}

test('chain.js: a view that goes stale while two invoices run only stops its own invoice', async () => {
  const chain = await import('../chain.js');
  try {
    const gate = {};
    gate.promise = new Promise((r) => { gate.release = r; });
    let current7 = true;
    let estimates = 0;
    const provider = liveWallet([A], { eth_estimateGas: async () => { if (++estimates === 1) await gate.promise; } });
    await chain.connectWallet(provider, { requestAccounts: false, address: A });
    const seven = chain.closeQuotes('7', { viewCurrent: () => current7 });
    await tick(5);
    current7 = false;
    await assert.rejects(chain.closeQuotes('8', { viewCurrent: () => true }), /rejected/);
    gate.release();
    await assert.rejects(seven, staleView);
    assert.equal(provider.sent.length, 1, 'only invoice 8 prompted');
    assert.equal(chain.connectedAddress(), A);
  } finally {
    chain.disconnectWallet();
  }
});

test('chain.js: uninvited lenders are rejected before operator checks or wallet prompts', async () => {
  const chain = await import('../chain.js');
  const { Interface, ZeroHash } = await import('ethers');
  const iface = new Interface(chain.BLINDFILL_ABI);
  const { demoCustomer, demoLenders } = chain.getDeployment();
  const provider = liveWallet([A]);
  provider.call = () => iface.encodeFunctionResult('invoice', [
    [B, demoCustomer, 3, 0, 0, 0, 900, 1, 1, demoLenders[0], [0, 0, 0], ...Array(10).fill(ZeroHash)],
  ]);
  try {
    await chain.connectWallet(provider, { requestAccounts: false, address: A });
    await assert.rejects(chain.quoteFee('7', 10_850n), /does not have that role/);
    assert.equal(provider.counts.eth_call, 1);
    assert.equal(provider.sent.length, 0);
    assert.equal(provider.signed.length, 0);
  } finally {
    chain.disconnectWallet();
  }
});

test('chain.js: quoteFee and settleInvoice stop after their reads when the view changed, before encrypting or decrypting', async () => {
  const chain = await import('../chain.js');
  const { Interface } = await import('ethers');
  const iface = new Interface(chain.BLINDFILL_ABI);
  const zero = `0x${'00'.repeat(32)}`;
  const closed = iface.encodeFunctionResult('invoice', [[A, B, 4, 3, 0, 0, 900, 1, 1, [A, B, A], [1, 1, 1], ...Array(10).fill(zero)]]);
  try {
    for (const action of ['quote', 'settle']) {
      let current = true;
      const provider = liveWallet([A], { eth_call: () => { current = false; } });
      provider.call = () => closed;
      await chain.connectWallet(provider, { requestAccounts: false, address: A });
      const run = action === 'quote'
        ? chain.quoteFee('7', 10_850n, { viewCurrent: () => current })
        : chain.settleInvoice('7', { viewCurrent: () => current });
      await assert.rejects(run, staleView, action);
      assert.equal(provider.counts.eth_call, 1, `${action}: stopped right after its read`);
      assert.ok(!provider.methods.includes('eth_estimateGas'), `${action}: no gas estimate`);
      assert.equal(provider.sent.length, 0, `${action}: no wallet prompt`);
      assert.equal(chain.connectedAddress(), A);
      chain.disconnectWallet();
    }
  } finally {
    chain.disconnectWallet();
  }
});

test('chain.js: decryptResult drops a proof that arrives after the view changed and stops retrying', async () => {
  const { decryptResult } = await import('../chain.js');
  const { AbiCoder } = await import('ethers');
  const coder = AbiCoder.defaultAbiCoder();
  const handle = `0x${'01'.repeat(32)}`;
  let release;
  let calls = 0;
  const sdk = { decryption: { decryptPublicValues: () => { calls++; return new Promise((r) => { release = r; }); } } };
  let current = true;
  const pending = decryptResult(sdk, handle, { delayMs: 1, viewCurrent: () => current });
  await tick();
  current = false;
  release({ abiEncodedClearValues: coder.encode(['uint8'], [2]), decryptionProof: '0x1234' });
  await assert.rejects(pending, staleView);
  assert.equal(calls, 1);

  let failures = 0;
  const flaky = { decryption: { decryptPublicValues: async () => { failures++; if (failures === 2) current = false; throw new Error('not ready'); } } };
  current = true;
  await assert.rejects(decryptResult(flaky, handle, { delayMs: 1, viewCurrent: () => current }), staleView);
  assert.equal(failures, 2, 'no retry after the view changed');

  const ok = { decryption: { decryptPublicValues: async () => ({ abiEncodedClearValues: coder.encode(['uint8'], [3]), decryptionProof: '0xab' }) } };
  assert.deepEqual(await decryptResult(ok, handle), { value: 3, proof: '0xab' }, 'old callers are unchanged');
});

test('guardProvider refuses a stale view at the wallet boundary without dropping the binding', async () => {
  const { guardProvider } = await import('../js/network.js');
  let view = true;
  let stale = 0;
  const inner = liveWallet([A], { eth_accounts: () => { view = false; } });
  const guarded = guardProvider(inner, { address: A, viewCurrent: () => view, onStale: () => { stale++; } });
  await assert.rejects(guarded.request({ method: 'eth_sendTransaction', params: [{ from: A }] }), staleView);
  assert.equal(inner.sent.length, 0, 'the view is re-checked after the last wallet round trip');
  assert.equal(stale, 0, 'onStale is for the wallet binding only');
  const throwing = guardProvider(liveWallet([A]), { address: A, viewCurrent: () => { throw new Error('boom'); } });
  await assert.rejects(throwing.request({ method: 'eth_sendTransaction', params: [{ from: A }] }), staleView);
  const legacy = liveWallet([A]);
  await assert.rejects(guardProvider(legacy, { address: A }).request({ method: 'eth_sendTransaction', params: [{ from: A }] }), /rejected/);
  assert.equal(legacy.sent.length, 1, 'no viewCurrent means no view check');
});

test('Reown provider switch for the same address rebinds to the new provider', async () => {
  const kit = fakeKit({ address: A });
  const { wallet, chain } = setup({ kit });
  await wallet.connect();
  const next = { kind: 'other-provider' };
  kit.provider = next;
  kit.setAccount(A);
  await tick(10);
  assert.equal(chain.calls.length, 2);
  assert.equal(chain.calls[1].provider, next);
  assert.equal(wallet.state.address, A);
});

test('a Reown chain switch during binding leaves the wallet unbound with a network message', async () => {
  const kit = fakeKit({ address: A });
  const { wallet, chain } = setup({ kit });
  const bind = chain.connectWallet;
  chain.connectWallet = async (provider, opts) => {
    const res = await bind(provider, opts);
    kit.chainId = 56;
    return res;
  };
  await wallet.connect();
  assert.equal(chain.address, null);
  assert.equal(wallet.state.status, 'idle');
  assert.match(wallet.state.message, /another network/);
});

test('switching to Ethereum unbinds the desk until the wallet returns to BSC testnet', async () => {
  const kit = fakeKit({ address: A });
  const { wallet, chain } = setup({ kit });
  await wallet.connect();
  kit.chainId = 1;
  kit.setAccount(A);
  await tick(10);
  assert.equal(chain.address, null);
  assert.equal(wallet.state.status, 'idle');
  assert.match(wallet.state.message, /BSC testnet/);
  kit.chainId = 97;
  kit.setAccount(A);
  await tick(10);
  assert.equal(chain.address, A);
  assert.equal(wallet.state.message, '');
  assert.equal(kit.switches, 0);
  assert.equal(kit.opens, 0);
  assert.equal(chain.calls.at(-1).opts.switchNetwork, false);
});

test('a rejected AppKit disconnect still clears local state, warns, and never auto-reconnects', async () => {
  const kit = fakeKit({ address: A });
  kit.disconnect = async () => { kit.disconnects++; throw new Error('relay unreachable'); };
  const { wallet, chain } = setup({ kit });
  await wallet.connect();
  const seen = [];
  wallet.subscribe((s) => seen.push(s.status));
  await wallet.disconnect();
  assert.equal(kit.disconnects, 1);
  assert.equal(chain.address, null);
  assert.equal(wallet.state.status, 'idle');
  assert.match(wallet.state.message, /did not confirm the disconnect/);
  assert.equal(kitAccountAddress(kit), A, 'AppKit still reports the session');

  kit.setAccount(A);
  chain.accountsChanged();
  await tick(10);
  assert.equal(chain.calls.length, 1, 'no automatic rebind');
  assert.equal(wallet.state.address, null);
  assert.ok(!seen.includes('connected'));

  assert.equal(await wallet.connect(), A, 'an explicit Connect binds again');
  assert.equal(chain.calls.length, 2);
  assert.equal(kit.opens, 0);
});

function kitAccountAddress(kit) {
  return kit.getAccount().isConnected ? kit.getAccount().address : null;
}

test('local state is cleared before a slow AppKit disconnect settles', async () => {
  const kit = fakeKit({ address: A });
  let release;
  kit.disconnect = () => new Promise((r) => { release = r; });
  const { wallet, chain } = setup({ kit });
  await wallet.connect();
  const done = wallet.disconnect();
  await tick();
  assert.equal(chain.address, null);
  assert.equal(wallet.state.status, 'idle');
  release();
  await done;
  assert.equal(wallet.state.message, '');
});

test('a Reown provider switch for the same address clears connected state before rebinding', async () => {
  const kit = fakeKit({ address: A });
  const { wallet, chain } = setup({ kit });
  await wallet.connect();
  const seen = [];
  wallet.subscribe((s) => seen.push({ status: s.status, address: s.address }));
  const bind = chain.connectWallet;
  let atBind = null;
  chain.connectWallet = async (provider, opts) => {
    atBind = { ...wallet.state };
    return bind(provider, opts);
  };
  kit.provider = { kind: 'other-provider' };
  kit.setAccount(A);
  await tick(10);
  assert.equal(atBind.status, 'connecting', 'visible state is cleared before the async bind');
  assert.equal(atBind.address, null);
  assert.deepEqual(seen[0], { status: 'connecting', address: null }, 'subscribers see the old binding end first');
  assert.deepEqual(seen.at(-1), { status: 'connected', address: A });
  assert.equal(chain.calls.at(-1).provider, kit.provider);
});

test('a Reown provider that keeps changing after the last retry fails closed', async () => {
  const kit = fakeKit({ address: A });
  const { wallet, chain } = setup({ kit });
  const bind = chain.connectWallet;
  chain.connectWallet = async (provider, opts) => {
    const res = await bind(provider, opts);
    kit.provider = { kind: `provider-${chain.calls.length}` };
    return res;
  };
  const seen = [];
  wallet.subscribe((s) => seen.push(s.status));
  assert.equal(await wallet.connect(), null);
  assert.equal(chain.calls.length, 4, 'one bind plus three bounded retries');
  assert.equal(chain.address, null, 'the last binding is dropped');
  assert.equal(wallet.state.status, 'idle');
  assert.equal(wallet.state.address, null);
  assert.match(wallet.state.message, /kept changing/);
  assert.ok(!seen.includes('connected'));
  await tick(10);
  assert.equal(chain.calls.length, 4, 'no automatic rebind afterwards');
});

test('an event-driven rebind for the same address that keeps moving never publishes connected', async () => {
  const kit = fakeKit({ address: A });
  const { wallet, chain } = setup({ kit });
  await wallet.connect();
  const bind = chain.connectWallet;
  chain.connectWallet = async (provider, opts) => {
    const res = await bind(provider, opts);
    kit.provider = { kind: `provider-${chain.calls.length}` };
    return res;
  };
  const seen = [];
  wallet.subscribe((s) => seen.push(s.status));
  kit.provider = { kind: 'switched' };
  kit.setAccount(A);
  await tick(10);
  assert.equal(chain.calls.length, 5);
  assert.equal(chain.address, null);
  assert.equal(wallet.state.status, 'idle');
  assert.equal(wallet.state.address, null);
  assert.equal(seen[0], 'connecting');
  assert.ok(!seen.includes('connected'));
  await tick(10);
  assert.equal(chain.calls.length, 5, 'no automatic rebind loop');
});

test('a failing bind while the Reown account keeps moving stops after the last retry', async () => {
  const kit = fakeKit({ address: A });
  const { wallet, chain } = setup({ kit });
  chain.fail = new Error('The wallet account changed while connecting. Try again.');
  const bind = chain.connectWallet;
  chain.connectWallet = async (provider, opts) => {
    kit.account = { isConnected: true, address: opts.address === A ? B : A, status: 'connected' };
    return bind(provider, opts);
  };
  assert.equal(await wallet.connect(), null);
  assert.equal(chain.calls.length, 4);
  assert.equal(chain.address, null);
  assert.equal(wallet.state.status, 'idle');
  assert.match(wallet.state.message, /kept changing/);
  await tick(10);
  assert.equal(chain.calls.length, 4);
});
