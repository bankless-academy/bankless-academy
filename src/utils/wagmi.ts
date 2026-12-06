import { PROJECT_NAME } from 'constants/index'
import { WagmiAdapter } from '@reown/appkit-adapter-wagmi'
import { createConnector } from 'wagmi'
import { baseAccount } from 'wagmi/connectors'
import {
  mainnet,
  optimism,
  polygon,
  base,
  sepolia,
  polygonMumbai,
  optimismSepolia,
  baseSepolia,
  arbitrum,
  arbitrumSepolia,
  type Chain,
} from '@reown/appkit/networks'

import { ENABLE_TESTNET } from 'constants/networks'
import { frameConnector } from './frameConnector'

const testChains = ENABLE_TESTNET
  ? [sepolia, arbitrumSepolia, baseSepolia, optimismSepolia, polygonMumbai]
  : []

export const networks: [Chain, ...Chain[]] = [
  mainnet,
  arbitrum,
  base,
  optimism,
  polygon,
  ...testChains,
]

// 1. Get projectID at https://cloud.walletconnect.com
export const WALLET_CONNECT_PROJECT_ID =
  process.env.NEXT_PUBLIC_WALLET_CONNECT_PROJECT_ID

// 2. Configure wagmi client
export const metadata = {
  name: PROJECT_NAME,
  description: `Connect to ${PROJECT_NAME}`,
  url: 'https://app.banklessacademy.com/',
  icons: ['https://app.banklessacademy.com/logo.jpg'],
}

// Check if we're in a Frame context
// baseAccount() always sends wallet_connect, even when wagmi only restores a
// session on page load. That needs a popup, which browsers block outside a
// click, so a refresh showed "requires your permission to open a new window".
// On reconnect, read the stored accounts instead (as wagmi's injected
// connector does). A real connect still goes through baseAccount unchanged.
function baseAccountConnector(parameters: Parameters<typeof baseAccount>[0]) {
  return createConnector((config) => {
    const inner = baseAccount(parameters)(config)
    let listeners: [string, (...args: any[]) => void][] = []
    return {
      ...inner,
      async connect(this: any, args: any = {}) {
        if (args.isReconnecting) {
          const accounts = await this.getAccounts()
          if (accounts.length) {
            if (!listeners.length) {
              const provider: any = await this.getProvider()
              listeners = [
                ['accountsChanged', this.onAccountsChanged.bind(this)],
                ['chainChanged', this.onChainChanged.bind(this)],
                ['disconnect', this.onDisconnect.bind(this)],
              ]
              listeners.forEach(([event, fn]) => provider.on(event, fn))
            }
            return { accounts, chainId: await this.getChainId() }
          }
        }
        return inner.connect.call(this, args)
      },
      async disconnect(this: any) {
        if (listeners.length) {
          const provider: any = await this.getProvider()
          listeners.forEach(([event, fn]) => provider.removeListener(event, fn))
          listeners = []
        }
        return inner.disconnect.call(this)
      },
    } as any
  })
}

const isFrame = typeof window !== 'undefined' && window.self !== window.top

// Check if we're in webapp or embed mode
const isWebappOrEmbed =
  typeof window !== 'undefined' &&
  (new URLSearchParams(window.location.search).get('webapp') === 'true' ||
    new URLSearchParams(window.location.search).get('embed') === 'true' ||
    localStorage.getItem('pwa') === 'true')

// Add Frame connector if we're in a Frame or in webapp/embed mode
// The Base connector (Base Account SDK) is registered here, synchronously.
// AppKit adds its own copy through a dynamic import, which can land after
// wagmi's reconnect-on-load has run: the Base session then can't be restored
// and a (hard) refresh logs the user out. AppKit skips its copy when a
// connector with id 'baseAccount' exists. Coinbase Wallet is left to AppKit.
const connectors =
  isFrame || isWebappOrEmbed
    ? [frameConnector()]
    : [
        baseAccountConnector({
          appName: PROJECT_NAME,
          appLogoUrl: metadata.icons[0],
        }),
      ]

// Configure wagmi adapter with Frame-specific settings
export const wagmiAdapter = new WagmiAdapter({
  networks,
  projectId: WALLET_CONNECT_PROJECT_ID,
  ssr: true,
  connectors,
  // Add Frame-specific configuration
  ...(isFrame && {
    autoConnect: true, // Auto-connect in Frame context
    pollingInterval: 1000, // Poll more frequently in Frame context
  }),
  // Add chain switching configuration
  batch: {
    multicall: {
      batchSize: 1024 * 200,
    },
  },
})

export const wagmiConfig = wagmiAdapter.wagmiConfig
