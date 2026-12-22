// Reown AppKit setup, loaded only when someone presses Connect wallet.
import { createAppKit } from '@reown/appkit'
import { EthersAdapter } from '@reown/appkit-adapter-ethers'
import { bscTestnet } from '@reown/appkit/networks'
import { OptionsController } from '@reown/appkit-controllers'
// The npm implementation, not Node's builtin or Vite's browser-external stub.
import { Buffer } from 'buffer/index.js'
import { CHAIN_ID, ensureBscTestnet as ensureChain } from './js/network.js'

export const network = bscTestnet

const RPC_URL = 'https://bsc-testnet-rpc.publicnode.com'

/** Puts an EIP-1193 provider on BSC testnet (97), adding the network when the wallet lacks it. */
export const ensureBscTestnet = (provider) => ensureChain(provider, { rpcUrl: RPC_URL })

const PREFLIGHT_TYPES = new Set(['INJECTED', 'ANNOUNCED'])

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

/**
 * AppKit 1.8 applies cloud authentication before mounting the modal, which checks a restored
 * wallet immediately. Clear it on assignment, not after the modal is ready.
 */
export function withoutSignIn(modal) {
  const unsubscribe = OptionsController.subscribeKey('siwx', (siwx) => {
    if (siwx) OptionsController.setSIWX(undefined)
  })
  modal.ready().then(unsubscribe, unsubscribe)
  return modal
}

export function createModal(projectId) {
  if (!projectId) throw new Error('WalletConnect is not configured in this build.')
  installBuffer()
  const { url, icons } = siteMetadata(globalThis.location.href)
  return withoutSignIn(createAppKit({
    adapters: [new BscTestnetEthersAdapter()],
    networks: [bscTestnet],
    defaultNetwork: bscTestnet,
    projectId,
    metadata: {
      name: 'BlindFill',
      description: 'Private invoice funding with Zama FHE. BSC testnet cUSDCMock only, no monetary value.',
      url,
      icons,
    },
    themeMode: 'light',
    themeVariables: {
      '--w3m-accent': '#693597',
      '--w3m-color-mix': '#f3edf7',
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
  }))
}
