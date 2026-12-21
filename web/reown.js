// Reown AppKit setup, loaded only when someone presses Connect wallet.
import { createAppKit } from '@reown/appkit'
import { EthersAdapter } from '@reown/appkit-adapter-ethers'
import { bscTestnet } from '@reown/appkit/networks'
// The npm implementation, not Node's builtin or Vite's browser-external stub.
import { Buffer } from 'buffer/index.js'

export const network = bscTestnet

const CHAIN_ID = 97
const CHAIN_HEX = '0x61'
const RPC_URL = 'https://bsc-testnet-rpc.publicnode.com'
const PREFLIGHT_TYPES = new Set(['INJECTED', 'ANNOUNCED'])

const BSC_TESTNET_PARAMS = {
  chainId: CHAIN_HEX,
  chainName: 'BNB Smart Chain Testnet',
  nativeCurrency: { name: 'Test BNB', symbol: 'tBNB', decimals: 18 },
  rpcUrls: [RPC_URL],
  blockExplorerUrls: ['https://testnet.bscscan.com'],
}

// Wallets and provider wrappers report "unknown chain" at different depths.
function isUnknownChain(error) {
  const seen = new Set()
  const stack = [error]
  while (stack.length) {
    const e = stack.pop()
    if (!e || typeof e !== 'object' || seen.has(e)) continue
    seen.add(e)
    if (Number(e.code) === 4902) return true
    stack.push(e.data?.originalError, e.data, e.error, e.cause, e.info?.error)
  }
  return false
}

const chainOf = async (provider) => Number(await provider.request({ method: 'eth_chainId' }))

/** Puts an EIP-1193 provider on BSC testnet (97), adding the network when the wallet lacks it. */
export async function ensureBscTestnet(provider) {
  if ((await chainOf(provider)) === CHAIN_ID) return
  const switchChain = () => provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: CHAIN_HEX }] })
  try {
    await switchChain()
  } catch (error) {
    if (!isUnknownChain(error)) throw error
    await provider.request({ method: 'wallet_addEthereumChain', params: [BSC_TESTNET_PARAMS] })
    // Some wallets add the network without switching to it.
    if ((await chainOf(provider)) !== CHAIN_ID) await switchChain()
  }
  if ((await chainOf(provider)) !== CHAIN_ID) throw new Error('Switch the wallet to BSC testnet (97).')
}

/**
 * EthersAdapter 1.8.24 turns a 4902 from wallet_switchEthereumChain into a generic "Switch network failed"
 * during connect, so a browser wallet without BSC testnet can never connect. Prepare the selected
 * injected or EIP-6963 wallet first; WalletConnect and other connectors go straight to the stock path.
 */
export class BscTestnetEthersAdapter extends EthersAdapter {
  async connect(params) {
    const connector = this.connectors.find((c) => String(c.id).toLowerCase() === String(params?.id).toLowerCase())
    const provider = connector?.provider
    if (Number(params?.chainId) === CHAIN_ID && PREFLIGHT_TYPES.has(connector?.type) && provider?.request) {
      await provider.request({ method: 'eth_requestAccounts' })
      await ensureBscTestnet(provider)
    }
    return super.connect(params)
  }
}

/**
 * WalletConnect session proposals use the global Buffer. AppKit's polyfills package declares
 * sideEffects:false, so Vite drops its global assignment from the production bundle.
 */
export function installBuffer() {
  globalThis.Buffer ??= Buffer
}

/**
 * Wallet metadata for the page the app is served from, so the same build works at the site root
 * (Vercel) and under /blindfill/ (GitHub Pages). Query and hash (the router) are dropped.
 */
export function siteMetadata(href) {
  const page = new URL(href)
  page.search = ''
  page.hash = ''
  const base = new URL('./', page)
  return { url: base.href, icons: [new URL('icon.svg', base).href] }
}

export function createModal(projectId) {
  if (!projectId) throw new Error('WalletConnect is not configured in this build.')
  installBuffer()
  const { url, icons } = siteMetadata(globalThis.location.href)
  return createAppKit({
    adapters: [new BscTestnetEthersAdapter()],
    networks: [bscTestnet],
    defaultNetwork: bscTestnet,
    projectId,
    metadata: {
      name: 'BlindFill',
      description: 'Sealed RFQ on BSC testnet with Zama FHE. Demo EURC and USDC test tokens only, no monetary value.',
      url,
      icons,
    },
    themeMode: 'light',
    themeVariables: {
      '--w3m-accent': '#1f3ef0',
      '--w3m-color-mix': '#f3eee3',
      '--w3m-color-mix-strength': 8,
      '--w3m-border-radius-master': '2px',
      '--w3m-z-index': 1000,
    },
    enableWalletConnect: true,
    enableInjected: true,
    enableEIP6963: true,
    enableCoinbase: false,
    enableBaseAccount: false,
    enableEmbedded: false,
    enableWalletGuide: false,
    allowUnsupportedChain: false,
    debug: false,
    features: {
      swaps: false,
      onramp: false,
      receive: false,
      send: false,
      email: false,
      emailShowWallets: false,
      socials: false,
      history: false,
      analytics: false,
      smartSessions: false,
      connectMethodsOrder: ['wallet'],
    },
  })
}
