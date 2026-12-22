// BSC testnet (97) helpers shared by the chain adapter and the Reown setup. No imports, so loading it
// never pulls in AppKit, ethers or the FHE SDK.
export const CHAIN_ID = 97
export const CHAIN_HEX = '0x61'
export const EXPLORER_URL = 'https://testnet.bscscan.com'
/** Public read endpoints in order of preference; reads move to the next one when an endpoint fails. */
export const RPC_URLS = Object.freeze([
  'https://bsc-testnet-rpc.publicnode.com',
  'https://bsc-testnet.bnbchain.org',
  'https://data-seed-prebsc-1-s1.bnbchain.org:8545',
  'https://bsc-testnet.drpc.org',
])

/** wallet_addEthereumChain parameters for BSC testnet; the caller supplies the public RPC it uses. */
export function bscTestnetParams(rpcUrl, explorerUrl = EXPLORER_URL) {
  return {
    chainId: CHAIN_HEX,
    chainName: 'BNB Smart Chain Testnet',
    nativeCurrency: { name: 'Test BNB', symbol: 'tBNB', decimals: 18 },
    rpcUrls: [rpcUrl],
    blockExplorerUrls: [explorerUrl],
  }
}

// Ethers and browser wallets nest the original RPC error at different depths.
export function* walletErrors(error) {
  const seen = new Set()
  const stack = [error]
  while (stack.length) {
    const e = stack.pop()
    if (!e || typeof e !== 'object' || seen.has(e)) continue
    seen.add(e)
    yield e
    stack.push(e.originalError, e.data, e.error, e.cause, e.info?.error)
  }
}

export const isUnknownChain = (error) => [...walletErrors(error)].some(e => Number(e.code) === 4902)
export const isUnauthorized = (error) => [...walletErrors(error)].some(e => Number(e.code) === 4100)

export const RELOAD_MESSAGE = 'BlindFill couldn’t load the wallet tools. Check your connection and reload this page.'

export function isModuleLoadError(error) {
  const missing = /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|unable to preload css|loading chunk .+ failed/i
  return [...walletErrors(error)].some(e => missing.test(e.message)) || (typeof error === 'string' && missing.test(error))
}

export function walletErrorMessage(error) {
  if (isModuleLoadError(error)) return RELOAD_MESSAGE
  const errors = [...walletErrors(error)]
  if (errors.some(e => e.code === 'ACTION_REJECTED' || Number(e.code) === 4001)) return 'Request rejected in the wallet.'
  if (isUnauthorized(error)) return 'Your wallet hasn’t allowed BlindFill to use this account on BSC testnet. Disconnect BlindFill in your wallet, then reconnect on BSC testnet (97).'
  if (errors.some(e => Number(e.code) === -32002)) return 'A wallet request is already open. Check your wallet to finish it.'
  if (errors.some(e => e.code === 'INSUFFICIENT_FUNDS' || /insufficient funds/i.test(e.message))) return 'Not enough tBNB for gas. Get free test BNB and try again.'
  if ((typeof error === 'string' && /could not coalesce/i.test(error)) ||
      errors.some(e => [e.message, e.shortMessage, e.reason].some(s => /could not coalesce/i.test(s)))) {
    return 'The wallet could not complete the request. Check the activity in your wallet before trying again.'
  }
}

const chainOf = async (provider) => Number(await provider.request({ method: 'eth_chainId' }))

export const requestAccountAccess = (provider) =>
  provider.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] })

/**
 * Puts an EIP-1193 provider on BSC testnet (97): switch, and on an unknown-chain error (4902 at any
 * depth) add the network with `rpcUrl` and switch again if the wallet did not.
 */
export async function ensureBscTestnet(provider, { rpcUrl, explorerUrl } = {}) {
  if (!rpcUrl) throw new Error('ensureBscTestnet needs the BSC testnet RPC URL.')
  if ((await chainOf(provider)) === CHAIN_ID) return
  const switchChain = () => provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: CHAIN_HEX }] })
  let added = false
  try {
    await switchChain()
  } catch (error) {
    if (!isUnknownChain(error)) throw error
    await provider.request({ method: 'wallet_addEthereumChain', params: [bscTestnetParams(rpcUrl, explorerUrl)] })
    added = true
    // Some wallets add the network without switching to it.
    if ((await chainOf(provider)) !== CHAIN_ID) await switchChain()
  }
  if ((await chainOf(provider)) !== CHAIN_ID) throw new Error('Switch the wallet to BSC testnet (97).')
  // MetaMask can still expose accounts authorized before the network existed, but reject sends.
  if (added && provider.isMetaMask && (await provider.request({ method: 'eth_accounts' })).length) {
    await requestAccountAccess(provider)
    if ((await chainOf(provider)) !== CHAIN_ID) throw new Error('Switch the wallet to BSC testnet (97).')
  }
}

const lower = (a) => (typeof a === 'string' ? a.toLowerCase() : null)

/**
 * True when `accounts` still exposes `address` as the account to sign with: anywhere in the list when the
 * account was picked explicitly (AppKit can select a non-first account), otherwise as the active one.
 */
export function accountsMatch(accounts, address, pinned) {
  if (!Array.isArray(accounts) || !accounts.length || !address) return false
  const want = lower(address)
  return pinned ? accounts.some((a) => lower(a) === want) : lower(accounts[0]) === want
}

const SIGNING = new Set([
  'eth_sendTransaction',
  'eth_signTransaction',
  'eth_sign',
  'personal_sign',
  'eth_signTypedData',
  'eth_signTypedData_v3',
  'eth_signTypedData_v4',
])

function signerParam(method, params) {
  if (!Array.isArray(params)) return null
  if (method === 'eth_sendTransaction' || method === 'eth_signTransaction') return params[0]?.from ?? null
  if (method === 'personal_sign') return params[1] ?? null
  return params[0] ?? null
}

/** True for requests that can open a wallet prompt. */
export const isPromptMethod = (method) =>
  SIGNING.has(method) || method === 'eth_requestAccounts' || String(method).startsWith('wallet_')

export class StaleWalletError extends Error {
  constructor(message = 'The wallet account or network changed. Check the wallet and try again.') {
    super(message)
    this.name = 'StaleWalletError'
    this.code = 'STALE_WALLET'
  }
}

/** The action no longer matches what the user is looking at. The wallet binding itself is still fine. */
export class StaleViewError extends Error {
  constructor(message = 'Cancelled because the invoice view changed. Nothing was sent.') {
    super(message)
    this.name = 'StaleViewError'
    this.code = 'STALE_VIEW'
  }
}

/** A caller predicate as a boolean; one that throws counts as not current. */
export function safePredicate(fn) {
  return () => {
    try {
      return Boolean(fn())
    } catch {
      return false
    }
  }
}

/**
 * Wraps an EIP-1193 provider so every request that can prompt is re-checked at the last moment: the
 * binding must still be current, the wallet must report chain 97 and still expose `address`, and the
 * request must be for `address`. Anything else is refused before it reaches the wallet, and `onStale`
 * runs so the owner can drop the binding. An optional `viewCurrent` predicate is checked last, right
 * before the request is forwarded; when it fails the request is refused with StaleViewError and
 * `onStale` does not run, because the binding is still valid.
 */
export function guardProvider(ethereum, { address, pinned = false, isCurrent = () => true, onStale = () => {}, viewCurrent = null }) {
  const viewOk = typeof viewCurrent === 'function' ? safePredicate(viewCurrent) : () => true
  const refuse = (message) => {
    onStale()
    throw new StaleWalletError(message)
  }
  return {
    async request(args) {
      const { method, params } = args ?? {}
      if (!isPromptMethod(method)) return ethereum.request(args)
      if (!isCurrent()) throw new StaleWalletError()
      if (!viewOk()) throw new StaleViewError()
      const from = signerParam(method, params)
      if (SIGNING.has(method) && from != null && lower(from) !== lower(address)) {
        throw new StaleWalletError('The request is for a different account than the connected one.')
      }
      const [chainId, accounts] = await Promise.all([
        ethereum.request({ method: 'eth_chainId' }),
        ethereum.request({ method: 'eth_accounts' }),
      ])
      if (!isCurrent()) throw new StaleWalletError()
      if (Number(chainId) !== CHAIN_ID) refuse('The wallet is no longer on BSC testnet (97). Reconnect and try again.')
      if (!accountsMatch(accounts, address, pinned)) refuse()
      if (!viewOk()) throw new StaleViewError()
      return ethereum.request(args)
    },
  }
}
