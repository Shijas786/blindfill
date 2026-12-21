// Reown AppKit setup, loaded only when someone presses Connect wallet.
import { createAppKit } from '@reown/appkit'
import { EthersAdapter } from '@reown/appkit-adapter-ethers'
import { bscTestnet } from '@reown/appkit/networks'

export const network = bscTestnet

const SITE = 'https://shijas786.github.io/blindfill/'

export function createModal(projectId) {
  if (!projectId) throw new Error('WalletConnect is not configured in this build.')
  return createAppKit({
    adapters: [new EthersAdapter()],
    networks: [bscTestnet],
    defaultNetwork: bscTestnet,
    projectId,
    metadata: {
      name: 'BlindFill',
      description: 'Sealed RFQ on BSC testnet with Zama FHE. Test tokens only.',
      url: SITE,
      icons: [`${SITE}icon.svg`],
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
