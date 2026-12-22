import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer as NodeBuffer } from 'node:buffer';
import { Buffer as NpmBuffer } from 'buffer/index.js';
import { OptionsController } from '@reown/appkit-controllers';
import { BscTestnetEthersAdapter, ensureBscTestnet, installBuffer, network, siteMetadata, withoutSignIn } from '../reown.js';

const A = '0x1111111111111111111111111111111111111111';

/** EIP-1193 double: a wallet that starts on `chainId` and only knows the chains in `known`. */
function fakeWallet({ chainId = 1, known = [1], unknownError = (e) => e, addSwitches = false, reject = null } = {}) {
  const w = {
    chainId,
    known: new Set(known),
    calls: [],
    async request({ method, params }) {
      w.calls.push(method);
      if (reject?.[method]) throw reject[method];
      switch (method) {
        case 'eth_requestAccounts':
        case 'eth_accounts':
          return [A];
        case 'eth_chainId':
          return '0x' + w.chainId.toString(16);
        case 'wallet_switchEthereumChain': {
          const id = Number(params[0].chainId);
          if (!w.known.has(id)) throw unknownError(Object.assign(new Error('Unrecognized chain ID'), { code: 4902 }));
          w.chainId = id;
          return null;
        }
        case 'wallet_addEthereumChain':
          w.added = params[0];
          w.known.add(Number(params[0].chainId));
          if (addSwitches) w.chainId = Number(params[0].chainId);
          return null;
        default:
          throw new Error(`unexpected ${method}`);
      }
    },
    on() {},
    removeListener() {},
  };
  return w;
}

function adapterWith(connector) {
  const adapter = new BscTestnetEthersAdapter();
  adapter.getCaipNetworks = () => [network];
  adapter.addConnector({ name: connector.id, chain: 'eip155', chains: [], ...connector });
  return adapter;
}

test('initial injected connect adds BSC testnet and switches before the stock connect', async () => {
  const wallet = fakeWallet();
  const adapter = adapterWith({ id: 'injected', type: 'INJECTED', provider: wallet });
  const res = await adapter.connect({ id: 'injected', type: 'INJECTED', chainId: 97 });
  assert.equal(res.address, A);
  assert.equal(res.chainId, 97);
  assert.equal(wallet.chainId, 97);
  assert.equal(wallet.added.chainId, '0x61');
  assert.deepEqual(wallet.added.rpcUrls, ['https://bsc-testnet-rpc.publicnode.com']);
  assert.equal(wallet.calls.filter((m) => m === 'wallet_addEthereumChain').length, 1);
});

test('EIP-6963 connector with a nested 4902 is prepared too', async () => {
  const nested = (inner) => Object.assign(new Error('Internal JSON-RPC error'), { code: -32603, data: { originalError: inner } });
  const wallet = fakeWallet({ unknownError: nested, addSwitches: true });
  const adapter = adapterWith({ id: 'io.metamask', type: 'ANNOUNCED', provider: wallet });
  const res = await adapter.connect({ id: 'IO.METAMASK', type: 'ANNOUNCED', chainId: 97 });
  assert.equal(res.address, A);
  assert.equal(wallet.chainId, 97);
  assert.equal(wallet.calls.filter((m) => m === 'wallet_addEthereumChain').length, 1);
});

test('a wallet already on 97 is not asked to switch or add during preflight', async () => {
  const wallet = fakeWallet({ chainId: 97, known: [97] });
  await ensureBscTestnet(wallet);
  assert.deepEqual(wallet.calls, ['eth_chainId']);
});

test('restoring injected accounts never asks for access or switches chains, even when locked', async () => {
  const provider = fakeWallet({ chainId: 97 });
  const id = 'io.metamask';
  const adapter = adapterWith({ id, type: 'ANNOUNCED', provider });
  assert.equal((await adapter.syncConnection({ id })).address, A);
  assert.equal((await adapter.getAccounts({ id })).accounts[0].address, A);
  assert.ok(provider.calls.every(m => ['eth_accounts', 'eth_chainId'].includes(m)));
  provider.request = async ({ method }) => { assert.equal(method, 'eth_accounts'); return []; };
  assert.equal(await adapter.syncConnection({ id }), undefined);
});

test('MetaMask grants the first account on chain 97, not before the network exists', async () => {
  const wallet = fakeWallet({ addSwitches: true });
  wallet.isMetaMask = true;
  const request = wallet.request;
  wallet.request = async (args) => {
    if (args.method === 'eth_accounts') return [];
    if (args.method === 'eth_requestAccounts') assert.equal(wallet.chainId, 97);
    return request(args);
  };
  const adapter = adapterWith({ id: 'io.metamask', type: 'ANNOUNCED', provider: wallet });
  assert.equal((await adapter.connect({ id: 'io.metamask', chainId: 97 })).address, A);
  assert.equal(wallet.calls.filter(m => m === 'eth_requestAccounts').length, 1);
});

test('MetaMask refreshes a pre-existing grant only after adding and switching networks', async () => {
  const wallet = fakeWallet();
  wallet.isMetaMask = true;
  const request = wallet.request;
  let grants = 0;
  wallet.request = async (args) => {
    if (args.method === 'wallet_requestPermissions') {
      assert.equal(wallet.chainId, 97);
      assert.deepEqual(args.params, [{ eth_accounts: {} }]);
      grants++;
      return [];
    }
    return request(args);
  };
  await ensureBscTestnet(wallet);
  await ensureBscTestnet(wallet);
  assert.equal(grants, 1);
});

test('a known chain is switched to without adding', async () => {
  const wallet = fakeWallet({ known: [1, 97] });
  await ensureBscTestnet(wallet);
  assert.equal(wallet.chainId, 97);
  assert.ok(!wallet.calls.includes('wallet_addEthereumChain'));
});

test('a wallet that stays off 97 after add fails clearly', async () => {
  const wallet = fakeWallet();
  wallet.known.add = () => {};
  await assert.rejects(ensureBscTestnet(wallet), (e) => e.code === 4902 || /97/.test(e.message));
  assert.equal(wallet.chainId, 1);
});

test('user rejections propagate and the stock connect never runs', async () => {
  const rejected = Object.assign(new Error('User rejected'), { code: 4001 });
  for (const method of ['wallet_switchEthereumChain', 'wallet_addEthereumChain', 'eth_requestAccounts']) {
    const wallet = fakeWallet({ reject: { [method]: rejected }, known: method === 'wallet_switchEthereumChain' ? [1, 97] : [1] });
    const adapter = adapterWith({ id: 'injected', type: 'INJECTED', provider: wallet });
    await assert.rejects(adapter.connect({ id: 'injected', type: 'INJECTED', chainId: 97 }), (e) => e === rejected);
    assert.notEqual(wallet.chainId, 97);
    assert.equal(adapter.connections.length, 0);
  }
});

test('WalletConnect connectors are not preflighted', async () => {
  const wallet = fakeWallet();
  const adapter = adapterWith({ id: 'walletConnect', type: 'WALLET_CONNECT', provider: wallet });
  await assert.rejects(adapter.connect({ id: 'walletConnect', type: 'WALLET_CONNECT', chainId: 97 }));
  assert.ok(!wallet.calls.includes('wallet_addEthereumChain'));
});

test('no window provider is used when the selected connector has none', async () => {
  const fallback = fakeWallet();
  globalThis.window = { ethereum: fallback };
  try {
    const adapter = adapterWith({ id: 'io.other', type: 'ANNOUNCED', provider: undefined });
    await assert.rejects(adapter.connect({ id: 'io.other', type: 'ANNOUNCED', chainId: 97 }), /Provider not found/);
    assert.deepEqual(fallback.calls, []);
  } finally {
    delete globalThis.window;
  }
});

test('constructing the adapter makes no wallet requests', () => {
  const wallet = fakeWallet();
  globalThis.window = { ethereum: wallet };
  try {
    new BscTestnetEthersAdapter();
    assert.deepEqual(wallet.calls, []);
  } finally {
    delete globalThis.window;
  }
});

test('wallet metadata on Vercel uses the site root without query or hash', () => {
  for (const href of [
    'https://blindfill-invoices.vercel.app/',
    'https://blindfill-invoices.vercel.app/#/receipts',
    'https://blindfill-invoices.vercel.app/?ref=x#/demo',
    'https://blindfill-invoices.vercel.app/index.html?ref=x',
  ]) {
    assert.deepEqual(siteMetadata(href), {
      url: 'https://blindfill-invoices.vercel.app/',
      icons: ['https://blindfill-invoices.vercel.app/icon.svg'],
    }, href);
  }
});

test('wallet metadata on GitHub Pages keeps the /blindfill/ base', () => {
  for (const href of [
    'https://shijas786.github.io/blindfill/',
    'https://shijas786.github.io/blindfill/#/receipts',
    'https://shijas786.github.io/blindfill/?utm=1#/demo',
    'https://shijas786.github.io/blindfill/index.html#/receipts',
  ]) {
    assert.deepEqual(siteMetadata(href), {
      url: 'https://shijas786.github.io/blindfill/',
      icons: ['https://shijas786.github.io/blindfill/icon.svg'],
    }, href);
  }
});

test('importing the module reads no window or location', async () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const trap = { configurable: true, get() { throw new Error('location read at import'); } };
  Object.defineProperty(globalThis, 'location', trap);
  Object.defineProperty(globalThis, 'window', trap);
  try {
    await import('../reown.js?no-location');
  } finally {
    delete globalThis.window;
    if (saved) Object.defineProperty(globalThis, 'location', saved);
    else delete globalThis.location;
  }
});

async function withGlobalBuffer(value, fn) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'Buffer');
  if (value === undefined) delete globalThis.Buffer;
  else globalThis.Buffer = value;
  try {
    return await fn();
  } finally {
    Object.defineProperty(globalThis, 'Buffer', saved);
  }
}

test('a browser without Buffer gets the npm implementation', async () => {
  await withGlobalBuffer(undefined, () => {
    installBuffer();
    assert.equal(globalThis.Buffer, NpmBuffer);
    assert.notEqual(globalThis.Buffer, NodeBuffer);
    assert.equal(globalThis.Buffer.from('hi').toString('hex'), '6869');
  });
});

test('an existing global Buffer is never replaced', async () => {
  const existing = function ExistingBuffer() {};
  await withGlobalBuffer(existing, () => {
    installBuffer();
    assert.equal(globalThis.Buffer, existing);
  });
});

test('importing the module does not touch the global Buffer', async () => {
  await withGlobalBuffer(undefined, async () => {
    await import('../reown.js?import-only');
    assert.equal(globalThis.Buffer, undefined);
  });
});

test('chain.js uses the shared helper: an injected wallet without 97 is added, then switched', async () => {
  const chain = await import('../chain.js');
  try {
    const wallet = fakeWallet();
    assert.deepEqual(await chain.connectWallet(wallet), { address: A, chainId: 97 });
    assert.equal(wallet.chainId, 97);
    assert.deepEqual(wallet.calls.filter((m) => m.startsWith('wallet_')), ['wallet_switchEthereumChain', 'wallet_addEthereumChain', 'wallet_switchEthereumChain']);
    assert.equal(wallet.added.chainId, '0x61');
    assert.deepEqual(wallet.added.rpcUrls, ['https://bsc-testnet-rpc.publicnode.com']);
    assert.deepEqual(wallet.added.blockExplorerUrls, ['https://testnet.bscscan.com']);
  } finally {
    chain.disconnectWallet();
  }
});

test('chain.js handles a nested 4902 through the shared helper and rejects a wallet that stays off 97', async () => {
  const chain = await import('../chain.js');
  try {
    const nested = (inner) => Object.assign(new Error('Internal JSON-RPC error'), { code: -32603, data: { originalError: inner } });
    const wallet = fakeWallet({ unknownError: nested, addSwitches: true });
    assert.deepEqual(await chain.connectWallet(wallet), { address: A, chainId: 97 });
    assert.equal(wallet.calls.filter((m) => m === 'wallet_addEthereumChain').length, 1);
    chain.disconnectWallet();

    const stuck = fakeWallet();
    stuck.known.add = () => {};
    await assert.rejects(chain.connectWallet(stuck));
    assert.equal(chain.connectedAddress(), null);
  } finally {
    chain.disconnectWallet();
  }
});

test('the shared helper is the one Reown and chain.js use, and chain.js never imports AppKit', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
  const chainSrc = read('../chain.js');
  const networkSrc = read('../js/network.js');
  assert.doesNotMatch(chainSrc, /@reown|reown\.js/, 'chain.js must not load AppKit');
  assert.match(chainSrc, /from '\.\/js\/network\.js'/);
  assert.match(read('../reown.js'), /from '\.\/js\/network\.js'/);
  assert.doesNotMatch(networkSrc, /^\s*import\s/m, 'network.js has no imports');
  assert.doesNotMatch(chainSrc, /wallet_addEthereumChain|wallet_switchEthereumChain/, 'no second copy of the switch logic');
});

test('cloud sign-in is cleared before the modal checks a restored wallet', async () => {
  const ready = Promise.withResolvers();
  withoutSignIn({ ready: () => ready.promise });
  OptionsController.setSIWX({ getSessions: async () => [] });
  await Promise.resolve(); // AppKit mounts the modal after awaiting base initialization.
  assert.equal(OptionsController.state.siwx, undefined);
  ready.resolve();
});
