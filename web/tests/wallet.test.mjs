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

function setup({ projectId = 'test-project', kit = fakeKit(), injected } = {}) {
  const chain = fakeChain(kit);
  const loads = { modal: 0, chain: 0, created: [] };
  const wallet = createWallet({
    projectId,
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
  assert.deepEqual(chain.calls[0].opts, { requestAccounts: false, address: A });
  assert.equal(wallet.state.status, 'connected');
  assert.equal(wallet.state.address, A);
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
  assert.deepEqual(chain.calls[0].opts, { requestAccounts: false, address: A });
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
  chain.accountsChanged();
  kit.setAccount(B);
  await tick(10);
  assert.equal(wallet.state.address, B);
  assert.equal(chain.address, B);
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
    await assert.rejects(chain.claimTestFunds('eur', 100));
    assert.equal(provider.sent.length, 1);
    assert.equal(provider.sent[0].from.toLowerCase(), B.toLowerCase());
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
    await assert.rejects(chain.claimTestFunds('eur', 100), /Connect a wallet first/);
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
