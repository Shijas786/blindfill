// BlindFill chain adapter for the web UI and the Node scripts. Chain 97 only.
import {
  AbiCoder,
  BrowserProvider,
  Contract,
  Interface,
  JsonRpcProvider,
  JsonRpcSigner,
  ZeroHash,
  getAddress,
  isAddress,
  isError,
  isHexString,
  keccak256,
} from 'ethers'
import { ZamaSDK, bscTestnet } from '@zama-fhe/sdk'
import { createConfig } from '@zama-fhe/sdk/ethers'
import evidence from './evidence.json' with { type: 'json' }
import { StaleViewError, StaleWalletError, accountsMatch, ensureBscTestnet, guardProvider, safePredicate } from './js/network.js'

export const CHAIN_ID = 97
export const RPC_URL = 'https://bsc-testnet-rpc.publicnode.com'
export const EXPLORER = 'https://testnet.bscscan.com'
export const KMS_VERIFIER = '0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB'
export const LOT_EUR_CENTS = 10_000n
export const STAGES = ['None', 'Open', 'Closed', 'Filled', 'NoFill', 'Expired']

export const BLINDFILL_ABI = [
  'function LOT_EUR_CENTS() view returns (uint64)',
  'function SLOTS() view returns (uint8)',
  'function MIN_WINDOW() view returns (uint48)',
  'function MAX_WINDOW() view returns (uint48)',
  'function SETTLE_GRACE() view returns (uint48)',
  'function eur() view returns (address)',
  'function usd() view returns (address)',
  'function orderCount() view returns (uint256)',
  'function order(uint256 id) view returns (tuple(address merchant, uint48 bidDeadline, uint48 closedAt, uint8 stage, uint8 bids, uint8 winner, address[3] dealers, uint48[3] bidAt, bytes32 maxPrice, bytes32 budget, bytes32 cap, bytes32 price, bytes32 result, bytes32 delivered, bytes32 paid, bytes32 change))',
  'function quote(uint256 id, uint8 slot) view returns (tuple(bytes32 ask, bytes32 funded, bytes32 eligible, bytes32 refund))',
  'function open(address[3] dealers, uint48 bidDeadline, bytes32 maxPrice, bytes proof) returns (uint256 id)',
  'function bid(uint256 id, bytes32 ask, bytes proof)',
  'function close(uint256 id)',
  'function settle(uint256 id, uint8 winner, bytes decryptionProof)',
  'function expire(uint256 id)',
  'event Opened(uint256 indexed id, address indexed merchant, address[3] dealers, uint48 bidDeadline)',
  'event Bid(uint256 indexed id, uint8 indexed slot, address indexed dealer)',
  'event Closed(uint256 indexed id, bytes32 result, uint8 bids)',
  'event Settled(uint256 indexed id, uint8 winner, address dealer)',
  'event Expired(uint256 indexed id)',
  'error InvalidTerms()',
  'error Unauthorized()',
  'error WrongStage()',
  'error LateBid()',
  'error AlreadyBid()',
  'error TooEarly()',
  'error InvalidResult()',
  'error InvalidKMSSignatures()',
  'error SenderNotAllowedToUseHandle(bytes32 handle, address sender)',
  'error NotOperator()',
  'error HandleNotAllowed()',
]

export const TOKEN_ABI = [
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function totalSupply() view returns (uint64)',
  'function FAUCET_CAP() view returns (uint64)',
  'function faucet(uint64 amount)',
  'function setOperator(address operator, uint48 until)',
  'function isOperator(address holder, address spender) view returns (bool)',
  'function confidentialBalanceOf(address account) view returns (bytes32)',
  'event Minted(address indexed to, uint64 amount)',
  'event OperatorSet(address indexed holder, address indexed operator, uint48 until)',
  'event ConfidentialTransfer(address indexed from, address indexed to, bytes32 moved)',
  'error InvalidAmount()',
  'error InvalidReceiver()',
  'error NotOperator()',
  'error HandleNotAllowed()',
]

const KMS_ABI = [
  'function verifyDecryptionEIP712KMSSignatures(bytes32[] handles, bytes decryptedResult, bytes decryptionProof) returns (bool)',
]

const blindFillInterface = new Interface(BLINDFILL_ABI)
const tokenInterface = new Interface(TOKEN_ABI)
const coder = AbiCoder.defaultAbiCoder()

const FRIENDLY = {
  InvalidTerms: 'Invalid order terms.',
  Unauthorized: 'This wallet is not one of the order’s dealers.',
  WrongStage: 'The order is not in the right stage for this action.',
  LateBid: 'The bidding window has closed.',
  AlreadyBid: 'This dealer already bid on this order.',
  TooEarly: 'Too early: wait for all dealers or the deadline.',
  InvalidResult: 'Invalid settlement result.',
  NotOperator: 'Authorize BlindFill on the test token first.',
  HandleNotAllowed: 'Encrypted value is not usable by this sender.',
  InvalidAmount: 'Faucet amount must be between 1 and the cap.',
  InvalidReceiver: 'Invalid receiver.',
  InvalidKMSSignatures: 'The decryption proof does not match this order.',
  SenderNotAllowedToUseHandle: 'Encrypted input was not made for this sender.',
}

// ---------------------------------------------------------------- deployment

export function getDeployment() {
  const d = evidence.deployment
  return d ? structuredClone(d) : null
}

export function explorerTx(hash) {
  return `${EXPLORER}/tx/${hash}`
}

export function explorerAddress(address) {
  return `${EXPLORER}/address/${address}`
}

/** Public settlement records, or [] before the first deployment. */
export async function getEvidence() {
  if (!evidence.deployment) return []
  return structuredClone(evidence.records ?? [])
}

export function readProvider(rpc = RPC_URL) {
  return new JsonRpcProvider(rpc, CHAIN_ID, { staticNetwork: true, batchMaxCount: 1 })
}

/**
 * Asks the node for its chain id. A staticNetwork provider never does this on
 * its own, so callers must check before trusting any read.
 */
export async function assertChain(provider) {
  const id = BigInt(await provider.send('eth_chainId', []))
  if (id !== BigInt(CHAIN_ID)) throw new Error('RPC is not BSC testnet (97).')
}

export async function checkedProvider(rpc = RPC_URL) {
  const provider = readProvider(rpc)
  try {
    await assertChain(provider)
    return provider
  } catch (error) {
    provider.destroy()
    throw error
  }
}
// ----------------------------------------------------------------- shared FHE

export function makeClient(signer, relayer) {
  return new ZamaSDK(createConfig({ signer, chains: [bscTestnet], relayers: { [CHAIN_ID]: relayer } }))
}

export function toCents(value) {
  const n = BigInt(value)
  if (n < 0n || n >= 2n ** 64n) throw new Error('Amount out of range.')
  return n
}

export async function encryptAmount(sdk, contractAddress, userAddress, cents) {
  const { encryptedValues, inputProof } = await sdk.encrypt({
    contractAddress,
    userAddress,
    values: [{ type: 'euint64', value: toCents(cents) }],
  })
  return [encryptedValues[0], inputProof]
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Public decryption of the order's winner slot, retried while the coprocessor catches up. An optional
 * `viewCurrent` predicate is checked around every attempt; once it fails, StaleViewError is thrown.
 */
export async function decryptWinner(sdk, handle, { attempts = 36, delayMs = 5000, onStatus, viewCurrent } = {}) {
  if (!handle || handle === ZeroHash) throw new Error('Order is not closed yet.')
  const current = typeof viewCurrent === 'function' ? safePredicate(viewCurrent) : null
  const checkView = () => {
    if (current && !current()) throw new StaleViewError()
  }
  let last
  for (let i = 0; i < attempts; i++) {
    checkView()
    let result = null
    try {
      const { abiEncodedClearValues, decryptionProof } = await sdk.decryption.decryptPublicValues([handle])
      const [winner] = coder.decode(['uint8'], abiEncodedClearValues)
      result = { winner: Number(winner), proof: decryptionProof }
    } catch (e) {
      last = e
    }
    checkView()
    if (result) return result
    onStatus?.(`Waiting for the public result (${i + 1}/${attempts})`)
    await sleep(delayMs)
  }
  throw new Error('Public decryption is not available yet: ' + errorMessage(last))
}

const STALE_CODES = new Set(['STALE_WALLET', 'STALE_VIEW'])

/**
 * The StaleWalletError or StaleViewError behind an error, including one ethers wrapped while relaying a
 * wallet request.
 */
function staleCause(error) {
  for (let e = error; e; e = e.cause) {
    for (const x of [e, e.error, e.info?.error]) if (STALE_CODES.has(x?.code)) return x
  }
  return null
}

export function errorMessage(error) {
  const stale = staleCause(error)
  if (stale) return stale.message || new StaleWalletError().message
  for (let e = error; e; e = e.cause) {
    const data = e.data ?? e.info?.error?.data ?? e.error?.data
    if (typeof data === 'string' && data.length >= 10) {
      for (const iface of [blindFillInterface, tokenInterface]) {
        try {
          const parsed = iface.parseError(data)
          if (parsed) return FRIENDLY[parsed.name] ?? parsed.name
        } catch {}
      }
    }
    if (e.revert?.name) return FRIENDLY[e.revert.name] ?? e.revert.name
    if (e.code === 'ACTION_REJECTED' || e.code === 4001) return 'Request rejected in the wallet.'
  }
  const text = String(error?.shortMessage || error?.reason || error?.message || 'Request failed')
  return text.slice(0, 240)
}

// --------------------------------------------------------- read-only verify

function check(checks, label, ok) {
  checks.push({ label, ok: Boolean(ok) })
  if (!ok) throw new Error(label)
}

function sameAddress(a, b) {
  return isAddress(a) && isAddress(b) && getAddress(a) === getAddress(b)
}

/** A read that never got an answer from the network, as opposed to an answer that did not match. */
class Unavailable extends Error {
  constructor(step, cause) {
    super(`${step}: ${errorMessage(cause)}`)
    this.step = step
    this.detail = errorMessage(cause)
  }
}

// ethers turns every failed eth_call into CALL_EXCEPTION. Only one that carries revert data, or a node
// message saying it reverted, is an answer from the contract; the rest (missing data, HTTP and RPC
// errors, timeouts) mean the call did not get through.
function isRevert(error) {
  for (let e = error; e; e = e.cause) {
    if (isError(e, 'CALL_EXCEPTION')) {
      if (typeof e.data === 'string' || e.revert) return true
      if (/revert/i.test(String(e.info?.error?.message ?? ''))) return true
    }
  }
  return false
}

/** Runs one network read; a transport failure becomes Unavailable, a contract revert is rethrown. */
async function net(step, fn) {
  try {
    return await fn()
  } catch (error) {
    if (isRevert(error)) throw error
    throw new Unavailable(step, error)
  }
}

/**
 * Independently re-checks a public settlement record against BSC testnet.
 * Read-only: no wallet, no keys, no writes. Never throws. When the RPC or the KMS verifier cannot be
 * reached the result is `{ ok: false, unavailable: true, error }`: not verified, but not a mismatch.
 */
export async function verifyEvidence(record, { rpc = RPC_URL } = {}) {
  const checks = []
  const provider = readProvider(rpc)
  const txPair = (label, hash) =>
    net(`read the ${label} transaction`, () => Promise.all([provider.getTransaction(hash), provider.getTransactionReceipt(hash)]))
  const readBlock = (number) => net(`read block ${number}`, () => provider.getBlock(number))
  try {
    const d = evidence.deployment
    check(checks, 'Deployment is published', d)
    check(checks, 'Record is for BSC testnet (97)', record?.chainId === CHAIN_ID)
    check(checks, 'Record targets the published contract', sameAddress(record?.contract, d.blindFill))
    const rpcChain = await net('read the RPC chain id', async () => BigInt(await provider.send('eth_chainId', [])))
    check(checks, 'RPC is BSC testnet (97)', rpcChain === BigInt(CHAIN_ID))

    const fill = new Contract(d.blindFill, BLINDFILL_ABI, provider)
    const code = await net('read the contract code', () => provider.getCode(d.blindFill))
    check(checks, 'Contract runtime code matches pinned hash', keccak256(code) === d.runtimeHash)
    const [eur, usd] = await net('read the contract tokens', () => Promise.all([fill.eur(), fill.usd()]))
    check(checks, 'Contract is bound to the published demo tokens', sameAddress(eur, d.eur) && sameAddress(usd, d.usd))

    const id = BigInt(record.orderId)
    const o = await net('read the order', () => fill.order(id))
    check(checks, 'Order merchant matches', sameAddress(o.merchant, record.merchant))
    check(
      checks,
      'Order dealers match',
      Array.isArray(record.dealers) && record.dealers.length === 3 && record.dealers.every((a, i) => sameAddress(a, o.dealers[i])),
    )
    const winner = record.winner
    check(checks, 'Record winner is slot 0-3', Number.isInteger(winner) && winner >= 0 && winner <= 3)
    const stage = STAGES[Number(o.stage)]
    check(checks, 'Order is settled on chain', stage === 'Filled' || stage === 'NoFill')
    check(checks, 'On-chain winner matches record', Number(o.winner) === winner)
    check(checks, 'Outcome matches winner', (winner === 0) === (stage === 'NoFill'))
    check(checks, 'Record outcome matches', record.outcome === (winner ? 'filled' : 'no-fill'))
    check(
      checks,
      'Record winning dealer matches',
      winner ? sameAddress(record.winningDealer, o.dealers[winner - 1]) : record.winningDealer === null,
    )

    const bidSlots = [1, 2, 3].filter((s) => Number(o.bidAt[s - 1]) !== 0)
    const absent = [1, 2, 3].filter((s) => !bidSlots.includes(s))
    const bids = record.txs?.bids
    const listed = Array.isArray(bids) ? bids.map((b) => b?.slot) : []
    check(checks, 'On-chain bid count matches bid slots', Number(o.bids) === bidSlots.length)
    check(
      checks,
      'Record lists each on-chain bid exactly once',
      Array.isArray(bids) &&
        listed.length === bidSlots.length &&
        listed.every(Number.isInteger) &&
        new Set(listed).size === listed.length &&
        bidSlots.every((s) => listed.includes(s)) &&
        new Set(bids.map((b) => String(b.tx).toLowerCase())).size === bids.length,
    )
    check(
      checks,
      'Record absent slots match',
      Array.isArray(record.absentSlots) &&
        record.absentSlots.length === absent.length &&
        record.absentSlots.every((s, i) => s === absent[i]),
    )
    check(checks, 'Winner placed a bid', winner === 0 || bidSlots.includes(winner))

    const [openTx, openReceipt] = await txPair('open', record.txs.open)
    check(checks, 'Open transaction succeeded', openReceipt?.status === 1 && sameAddress(openTx?.to, d.blindFill))
    check(checks, 'Merchant sent the open transaction', sameAddress(openTx.from, record.merchant))
    const opened = parseLogs(openReceipt, d.blindFill).find((l) => l.name === 'Opened')
    check(
      checks,
      'Open created this order id',
      opened && opened.args.id === id && sameAddress(opened.args.merchant, o.merchant) && Number(opened.args.bidDeadline) === Number(o.bidDeadline),
    )
    const openBlock = await readBlock(openReceipt.blockNumber)
    check(
      checks,
      'Open time and bid deadline match',
      openBlock && record.openedAt === openBlock.timestamp && record.bidDeadline === Number(o.bidDeadline),
    )

    const [closeTx, closeReceipt] = await txPair('close', record.txs.close)
    check(checks, 'Close transaction succeeded', closeReceipt?.status === 1 && sameAddress(closeTx?.to, d.blindFill))
    const closed = parseLogs(closeReceipt, d.blindFill).find((l) => l.name === 'Closed')
    check(
      checks,
      'Close published the result handle',
      closed?.args.id === id && closed.args.result === o.result && Number(closed.args.bids) === bidSlots.length,
    )
    const closeBlock = await readBlock(closeReceipt.blockNumber)
    check(checks, 'Close time matches', closeBlock && Number(o.closedAt) === closeBlock.timestamp)

    for (const b of bids) {
      const [tx, receipt] = await txPair(`slot ${b.slot} bid`, b.tx)
      const ev = receipt && parseLogs(receipt, d.blindFill).find((l) => l.name === 'Bid')
      check(
        checks,
        `Bid in slot ${b.slot} was sent by its dealer`,
        receipt?.status === 1 &&
          sameAddress(tx?.to, d.blindFill) &&
          ev?.args.id === id &&
          Number(ev.args.slot) === b.slot &&
          sameAddress(ev.args.dealer, o.dealers[b.slot - 1]) &&
          sameAddress(tx.from, o.dealers[b.slot - 1]),
      )
      const block = await readBlock(receipt.blockNumber)
      check(
        checks,
        `Bid in slot ${b.slot} block and time match`,
        block &&
          receipt.blockNumber >= openReceipt.blockNumber &&
          receipt.blockNumber <= closeReceipt.blockNumber &&
          block.timestamp === Number(o.bidAt[b.slot - 1]) &&
          block.timestamp < Number(o.bidDeadline),
      )
    }

    const [settleTx, settleReceipt] = await txPair('settle', record.txs.settle)
    check(checks, 'Settle transaction succeeded', settleReceipt?.status === 1 && sameAddress(settleTx?.to, d.blindFill))
    const call = fill.interface.decodeFunctionData('settle', settleTx.data)
    check(checks, 'Settle call is for this order and winner', call.id === id && Number(call.winner) === winner)
    const settled = parseLogs(settleReceipt, d.blindFill).find((l) => l.name === 'Settled')
    check(
      checks,
      'Settled event matches',
      settled?.args.id === id &&
        Number(settled.args.winner) === winner &&
        (winner === 0 ? settled.args.dealer === '0x0000000000000000000000000000000000000000' : sameAddress(settled.args.dealer, o.dealers[winner - 1])),
    )
    const settleBlock = await readBlock(settleReceipt.blockNumber)
    check(
      checks,
      'Settle block and time match',
      settleBlock && record.settledBlock === settleReceipt.blockNumber && record.settledAt === settleBlock.timestamp,
    )
    const blocks = [openReceipt.blockNumber, closeReceipt.blockNumber, settleReceipt.blockNumber]
    check(checks, 'Open, close and settle are in order', blocks[0] <= blocks[1] && blocks[1] <= blocks[2])
    const kms = new Contract(KMS_VERIFIER, KMS_ABI, provider)
    let signed = false
    try {
      signed = await net('call the Zama KMS verifier', () =>
        kms.verifyDecryptionEIP712KMSSignatures.staticCall([o.result], coder.encode(['uint8'], [winner]), call.decryptionProof),
      )
    } catch (error) {
      if (error instanceof Unavailable) throw error
    }
    check(checks, 'Zama KMS signatures prove the winner slot', signed === true)

    return { ok: true, orderId: String(id), winner, outcome: winner ? 'filled' : 'no-fill', block: settleReceipt.blockNumber, checks }
  } catch (error) {
    const failed = checks.find((c) => !c.ok)
    const unavailable = !failed && error instanceof Unavailable
    return {
      ok: false,
      ...(unavailable ? { unavailable: true, reason: error.detail } : {}),
      orderId: record?.orderId != null ? String(record.orderId) : null,
      winner: record?.winner ?? null,
      outcome: null,
      checks,
      error: failed
        ? `Check failed: ${failed.label}`
        : unavailable
          ? `Verification unavailable: could not ${error.message}`
          : errorMessage(error),
    }
  } finally {
    provider.destroy()
  }
}

function parseLogs(receipt, address) {
  return receipt.logs
    .filter((l) => sameAddress(l.address, address))
    .map((l) => {
      try {
        return blindFillInterface.parseLog(l)
      } catch {
        return null
      }
    })
    .filter(Boolean)
}

// ------------------------------------------------------ injected wallet (live)

/**
 * `active` is the frozen snapshot of the current binding ({ generation, ethereum, provider, signer,
 * address, pinned, sdk }). Actions capture it once and never read the session again, so an action
 * started for one account can never pick up a later account's signer or SDK.
 */
const session = { generation: 0, active: null, ethereum: null, off: null, listeners: new Set() }

function requireDeployment() {
  const d = evidence.deployment
  if (!d) throw new Error('BlindFill is not deployed yet.')
  return d
}

function requireSession() {
  if (!session.active) throw new Error('Connect a wallet first.')
  return session.active
}

const isLive = (s) => s === session.active && s.generation === session.generation

/**
 * Re-asks the wallet for its chain and accounts right before a step that uses the snapshot. A change
 * the wallet did not announce still drops the binding.
 */
async function assertLive(s) {
  if (!isLive(s)) throw new StaleWalletError()
  const [chainId, accounts] = await Promise.all([
    s.ethereum.request({ method: 'eth_chainId' }),
    s.ethereum.request({ method: 'eth_accounts' }),
  ])
  if (!isLive(s)) throw new StaleWalletError()
  if (Number(chainId) !== CHAIN_ID || !accountsMatch(accounts, s.address, s.pinned)) {
    invalidate(s.generation)
    throw new StaleWalletError()
  }
}

function emitChange() {
  for (const fn of session.listeners) {
    try {
      fn({ address: session.active?.address ?? null })
    } catch {}
  }
}

function dropSession() {
  const s = session.active
  session.active = null
  try {
    session.off?.()
  } catch {}
  session.off = null
  session.ethereum = null
  try {
    s?.sdk?.dispose()
  } catch {}
}

/** Ends binding `generation` if it is still the current one, and tells subscribers. */
function invalidate(generation) {
  if (generation !== session.generation) return
  session.generation++
  dropSession()
  emitChange()
}

export function hasInjectedWallet() {
  return Boolean(globalThis.window?.ethereum)
}

/** Subscribe to wallet account/chain changes. Returns an unsubscribe function. */
export function onWalletChange(fn) {
  session.listeners.add(fn)
  return () => session.listeners.delete(fn)
}

/**
 * Wallet events for one binding. While binding, the connect flow itself can announce the chosen
 * account or the switch to 97, so only events that move away from those end it; once bound, any
 * account, chain or disconnect event ends it.
 */
function watch(ethereum, bind) {
  const onAccounts = (accounts) => {
    if (!bind.done && (!bind.selected || accountsMatch(accounts, bind.selected, bind.pinned))) return
    invalidate(bind.generation)
  }
  const onChain = (chainId) => {
    if (!bind.done && Number(chainId) === CHAIN_ID) return
    invalidate(bind.generation)
  }
  const onDisconnect = () => invalidate(bind.generation)
  ethereum.on?.('accountsChanged', onAccounts)
  ethereum.on?.('chainChanged', onChain)
  ethereum.on?.('disconnect', onDisconnect)
  return () => {
    ethereum.removeListener?.('accountsChanged', onAccounts)
    ethereum.removeListener?.('chainChanged', onChain)
    ethereum.removeListener?.('disconnect', onDisconnect)
  }
}

/**
 * Binds an EIP-1193 provider to the adapter. `requestAccounts: false` reads `eth_accounts` only, for a
 * provider that is already connected (a Reown/WalletConnect session), so no second wallet prompt appears.
 * `address` pins the account to sign with; it must be one of the provider's accounts. Any previous
 * session is dropped first, so a failed or superseded bind never leaves an old signer behind.
 */
export async function connectWallet(ethereum = globalThis.window?.ethereum, { requestAccounts = true, address } = {}) {
  if (!ethereum) throw new Error('No injected wallet found.')
  const generation = ++session.generation
  dropSession()
  const bind = { generation, selected: null, pinned: address != null, done: false }
  const off = watch(ethereum, bind)
  session.ethereum = ethereum
  session.off = off
  const stale = () => generation !== session.generation
  const checkpoint = () => {
    if (stale()) throw new StaleWalletError('The wallet connection changed. Try again.')
  }
  try {
    const accounts = await ethereum.request({ method: requestAccounts ? 'eth_requestAccounts' : 'eth_accounts' })
    checkpoint()
    if (!Array.isArray(accounts) || !accounts.length || !isAddress(accounts[0])) {
      throw new Error('The wallet did not share an account.')
    }
    let selected = accounts[0]
    if (bind.pinned) {
      selected = accounts.find((a) => sameAddress(a, address))
      if (!selected) throw new Error('The selected account is not available in the wallet. Reconnect and try again.')
    }
    selected = getAddress(selected)
    bind.selected = selected
    await ensureBscTestnet(ethereum, { rpcUrl: RPC_URL, explorerUrl: EXPLORER })
    checkpoint()
    const guarded = guardProvider(ethereum, {
      address: selected,
      pinned: bind.pinned,
      isCurrent: () => !stale() && bind.done,
      onStale: () => invalidate(generation),
    })
    const provider = new BrowserProvider(guarded, CHAIN_ID)
    let signer
    try {
      signer = await provider.getSigner(selected)
    } catch (error) {
      checkpoint()
      const now = await ethereum.request({ method: 'eth_accounts' })
      if (staleCause(error) || !accountsMatch(now, selected, bind.pinned)) {
        throw new StaleWalletError('The wallet account changed while connecting. Try again.')
      }
      throw error
    }
    checkpoint()
    if (getAddress(await signer.getAddress()) !== selected) throw new Error('The wallet returned a different account.')
    const { web } = await import('@zama-fhe/sdk/web')
    checkpoint()
    const [chainId, current] = await Promise.all([
      ethereum.request({ method: 'eth_chainId' }),
      ethereum.request({ method: 'eth_accounts' }),
    ])
    checkpoint()
    if (Number(chainId) !== CHAIN_ID) throw new Error('Switch the wallet to BSC testnet (97).')
    if (!accountsMatch(current, selected, bind.pinned)) throw new StaleWalletError('The wallet account changed while connecting. Try again.')
    const sdk = makeClient(signer, web({ offloadEncrypt: false }))
    bind.done = true
    session.active = Object.freeze({ generation, ethereum, provider, signer, address: selected, pinned: bind.pinned, sdk })
    return { address: selected, chainId: CHAIN_ID }
  } catch (error) {
    off()
    if (!stale()) {
      session.generation++
      dropSession()
    }
    throw error
  }
}

export function disconnectWallet() {
  session.generation++
  dropSession()
  emitChange()
}
export function connectedAddress() {
  return session.active?.address ?? null
}
function contracts(runner) {
  const d = requireDeployment()
  return {
    d,
    fill: new Contract(d.blindFill, BLINDFILL_ABI, runner),
    eur: new Contract(d.eur, TOKEN_ABI, runner),
    usd: new Contract(d.usd, TOKEN_ABI, runner),
  }
}

/**
 * The receipt of a wallet speed-up (same call, same nonce, higher fee) that ethers reports as
 * TRANSACTION_REPLACED, or null for anything else: cancellations, other calls, reverts, mismatches.
 */
export function repricedReceipt(tx, error) {
  if (!isError(error, 'TRANSACTION_REPLACED')) return null
  if (error.reason !== 'repriced' || error.cancelled !== false) return null
  const r = error.replacement
  const receipt = error.receipt
  if (!tx || !r || !receipt || receipt.status !== 1) return null
  if (!isHexString(r.hash, 32) || r.hash === tx.hash || error.hash !== r.hash || receipt.hash !== r.hash) return null
  const same = (a, b) => (a == null && b == null) || (a != null && b != null && sameAddress(a, b))
  if (!sameAddress(r.from, tx.from) || !sameAddress(receipt.from, tx.from)) return null
  if (!same(r.to, tx.to) || !same(receipt.to, tx.to)) return null
  if (r.nonce !== tx.nonce || String(r.data).toLowerCase() !== String(tx.data).toLowerCase() || BigInt(r.value ?? 0) !== BigInt(tx.value ?? 0)) return null
  if (r.chainId != null && tx.chainId != null && BigInt(r.chainId) !== BigInt(tx.chainId)) return null
  return receipt
}

export async function send(promise, onStatus) {
  let tx
  try {
    tx = await promise
    onStatus?.(`Submitted ${tx.hash}`)
    let receipt
    try {
      receipt = await tx.wait()
    } catch (error) {
      receipt = repricedReceipt(tx, error)
      if (!receipt) throw error
      onStatus?.(`Sped up as ${receipt.hash}`)
    }
    if (receipt?.status !== 1) throw new Error('Transaction reverted.')
    return receipt
  } catch (error) {
    const out = new Error(errorMessage(error))
    // Callers tell a refused stale request apart from a real failure by its code.
    const stale = staleCause(error)
    if (stale) out.code = stale.code
    throw out
  }
}
function asset(name) {
  if (name !== 'eur' && name !== 'usd') throw new Error('Asset must be "eur" or "usd".')
  return name
}

/**
 * Sends one transaction for snapshot `s`. The wallet is re-checked here, and the guarded provider checks
 * again at the eth_sendTransaction itself, after gas estimation.
 */
async function dispatch(s, onStatus, makeTx, op) {
  await assertLive(s)
  op?.check()
  return send(Promise.resolve().then(makeTx), onStatus)
}

/**
 * Signer and view checkpoint for one order action. Without `viewCurrent` this is the session signer, as
 * before. With it, the action gets its own guarded provider and a signer pinned to the session account,
 * so the predicate is re-checked at this action's eth_sendTransaction and nowhere else. A stale view
 * refuses the request without a prompt and leaves the wallet binding and other actions untouched.
 */
function operation(s, viewCurrent) {
  if (typeof viewCurrent !== 'function') return { signer: s.signer, viewCurrent: undefined, check() {}, close() {} }
  const current = safePredicate(viewCurrent)
  const guarded = guardProvider(s.ethereum, {
    address: s.address,
    pinned: s.pinned,
    isCurrent: () => isLive(s),
    onStale: () => invalidate(s.generation),
    viewCurrent: current,
  })
  const provider = new BrowserProvider(guarded, CHAIN_ID)
  return {
    signer: new JsonRpcSigner(provider, s.address),
    viewCurrent: current,
    check() {
      if (!current()) throw new StaleViewError()
    },
    close() {
      provider.destroy()
    },
  }
}

/** Runs a private read for snapshot `s` and refuses to return it if the wallet changed meanwhile. */
async function privateRead(s, read) {
  await assertLive(s)
  const value = await read()
  await assertLive(s)
  return value
}

/** Mint public test balance (cents) of the demo EUR or USD token to the connected wallet. */
export async function claimTestFunds(name, cents, { onStatus } = {}) {
  const s = requireSession()
  const token = contracts(s.signer)[asset(name)]
  const amount = toCents(cents)
  const receipt = await dispatch(s, onStatus, () => token.faucet(amount))
  return { hash: receipt.hash }
}

/** Let BlindFill pull the connected wallet's demo token until `seconds` from now. */
export async function authorize(name, { seconds = 86_400, onStatus } = {}) {
  const s = requireSession()
  const c = contracts(s.signer)
  const token = c[asset(name)]
  const until = Math.floor(Date.now() / 1000) + Number(seconds)
  const receipt = await dispatch(s, onStatus, () => token.setOperator(c.d.blindFill, until))
  return { hash: receipt.hash, until }
}

export async function revoke(name, { onStatus } = {}) {
  const s = requireSession()
  const c = contracts(s.signer)
  const token = c[asset(name)]
  const receipt = await dispatch(s, onStatus, () => token.setOperator(c.d.blindFill, 0))
  return { hash: receipt.hash }
}

export async function isAuthorized(name, address = connectedAddress()) {
  const provider = await checkedProvider()
  try {
    const c = contracts(provider)
    return await c[asset(name)].isOperator(address, c.d.blindFill)
  } finally {
    provider.destroy()
  }
}

/** Merchant: lock an encrypted maximum price (USD cents) for one 100 EUR lot. */
export async function openOrder({ dealers, maxPriceCents, windowSeconds = 900, onStatus } = {}) {
  const s = requireSession()
  const { signer, sdk, address } = s
  const c = contracts(signer)
  const list = (dealers ?? []).map((a) => getAddress(a))
  if (list.length !== 3 || new Set(list).size !== 3) throw new Error('Enter three distinct dealer addresses.')
  if (list.includes(address)) throw new Error('The merchant cannot be a dealer.')
  if (!(await c.usd.isOperator(address, c.d.blindFill))) throw new Error(FRIENDLY.NotOperator)
  const latest = await signer.provider.getBlock('latest')
  const deadline = Number(latest.timestamp) + Number(windowSeconds)
  onStatus?.('Encrypting the maximum price locally')
  const [handle, proof] = await encryptAmount(sdk, c.d.blindFill, address, maxPriceCents)
  const receipt = await dispatch(s, onStatus, () => c.fill.open(list, deadline, handle, proof))
  const opened = parseLogs(receipt, c.d.blindFill).find((l) => l.name === 'Opened')
  return { hash: receipt.hash, orderId: String(opened.args.id), bidDeadline: deadline }
}

/**
 * Dealer: post one encrypted ask (USD cents) and fund the 100 EUR lot. Order actions accept an optional
 * `viewCurrent()` predicate: it is re-checked after every await and at the wallet boundary, and once it
 * returns false the action stops with StaleViewError (code 'STALE_VIEW') before any wallet prompt.
 */
export async function placeBid(orderId, askCents, { onStatus, viewCurrent } = {}) {
  const s = requireSession()
  const op = operation(s, viewCurrent)
  try {
    const { sdk, address } = s
    const c = contracts(op.signer)
    op.check()
    if (!(await c.eur.isOperator(address, c.d.blindFill))) throw new Error(FRIENDLY.NotOperator)
    op.check()
    onStatus?.('Encrypting the ask locally')
    const [handle, proof] = await encryptAmount(sdk, c.d.blindFill, address, askCents)
    const receipt = await dispatch(s, onStatus, () => c.fill.bid(BigInt(orderId), handle, proof), op)
    return { hash: receipt.hash }
  } finally {
    op.close()
  }
}

export async function closeOrder(orderId, { onStatus, viewCurrent } = {}) {
  const s = requireSession()
  const op = operation(s, viewCurrent)
  try {
    const { fill } = contracts(op.signer)
    op.check()
    const receipt = await dispatch(s, onStatus, () => fill.close(BigInt(orderId)), op)
    return { hash: receipt.hash }
  } finally {
    op.close()
  }
}

/** Anyone: fetch the KMS-signed winner slot and settle both legs on chain. */
export async function settleOrder(orderId, { onStatus, viewCurrent } = {}) {
  const s = requireSession()
  const op = operation(s, viewCurrent)
  try {
    const { fill } = contracts(op.signer)
    op.check()
    const o = await fill.order(BigInt(orderId))
    op.check()
    if (STAGES[Number(o.stage)] !== 'Closed') throw new Error(FRIENDLY.WrongStage)
    const { winner, proof } = await decryptWinner(s.sdk, o.result, { onStatus, viewCurrent: op.viewCurrent })
    const receipt = await dispatch(s, onStatus, () => fill.settle(BigInt(orderId), winner, proof), op)
    return { hash: receipt.hash, winner }
  } finally {
    op.close()
  }
}

export async function expireOrder(orderId, { onStatus, viewCurrent } = {}) {
  const s = requireSession()
  const op = operation(s, viewCurrent)
  try {
    const { fill } = contracts(op.signer)
    op.check()
    const receipt = await dispatch(s, onStatus, () => fill.expire(BigInt(orderId)), op)
    return { hash: receipt.hash }
  } finally {
    op.close()
  }
}

/**
 * Public view of an order. Works without a wallet. `winner` is set only once the order settled
 * (Filled or NoFill); `chainTime` is the latest block's timestamp in seconds, for deadline checks.
 */
export async function readOrder(orderId, { rpc = RPC_URL } = {}) {
  const provider = await checkedProvider(rpc)
  try {
    const { fill } = contracts(provider)
    const [o, latest] = await Promise.all([fill.order(BigInt(orderId)), provider.getBlock('latest')])
    if (Number(o.stage) === 0) return null
    const chainTime = Number(latest?.timestamp)
    if (!Number.isSafeInteger(chainTime) || chainTime <= 0) throw new Error('Could not read the latest BSC testnet block.')
    const stage = STAGES[Number(o.stage)]
    const me = connectedAddress()
    const slot = me ? o.dealers.findIndex((a) => sameAddress(a, me)) + 1 : 0
    return {
      orderId: String(orderId),
      stage,
      merchant: o.merchant,
      dealers: [...o.dealers],
      bidAt: o.bidAt.map(Number),
      bids: Number(o.bids),
      bidDeadline: Number(o.bidDeadline),
      closedAt: Number(o.closedAt),
      winner: stage === 'Filled' || stage === 'NoFill' ? Number(o.winner) : null,
      chainTime,
      role: me && sameAddress(o.merchant, me) ? 'merchant' : slot ? `dealer${slot}` : 'observer',
    }
  } finally {
    provider.destroy()
  }
}

async function decryptHandles(s, entries) {
  const live = entries.filter(([, h, c]) => h && h !== ZeroHash && c)
  if (!live.length) {
    await assertLive(s)
    return {}
  }
  const clear = await privateRead(s, () =>
    s.sdk.decryption.decryptValues(live.map(([, h, c]) => ({ encryptedValue: h, contractAddress: c }))),
  )
  return Object.fromEntries(live.map(([k, h]) => [k, BigInt(clear[h])]))
}

/** Private receipt for the connected wallet (asks for a decryption signature). Values in cents. */
export async function readMyReceipt(orderId) {
  const s = requireSession()
  const { address, signer } = s
  const { d, fill } = contracts(signer)
  const id = BigInt(orderId)
  const o = await fill.order(id)
  const at = d.blindFill
  if (sameAddress(o.merchant, address)) {
    const settled = Number(o.stage) >= 3
    const values = await decryptHandles(s, [
      ['maxPrice', o.maxPrice, at],
      ['budget', o.budget, at],
      ['price', Number(o.winner) > 0 ? o.price : null, at],
      ['delivered', settled ? o.delivered : null, at],
      ['change', settled ? o.change : null, at],
    ])
    return { role: 'merchant', ...values }
  }
  const slot = o.dealers.findIndex((a) => sameAddress(a, address)) + 1
  if (!slot) {
    await assertLive(s)
    return { role: 'observer' }
  }
  const q = await fill.quote(id, slot)
  const won = Number(o.stage) === 3 && Number(o.winner) === slot
  const values = await decryptHandles(s, [
    ['ask', q.ask, at],
    ['funded', q.funded, at],
    ['refund', q.refund, at],
    ['price', won ? o.price : null, at],
    ['paid', won ? o.paid : null, at],
  ])
  return { role: `dealer${slot}`, won, ...values }
}

/** Decrypts the connected wallet's demo EUR and USD balances (cents). */
export async function readMyBalances() {
  const s = requireSession()
  const { address, signer } = s
  const c = contracts(signer)
  const [e, u] = await Promise.all([c.eur.confidentialBalanceOf(address), c.usd.confidentialBalanceOf(address)])
  const values = await decryptHandles(s, [
    ['eur', e, c.d.eur],
    ['usd', u, c.d.usd],
  ])
  return { eur: values.eur ?? 0n, usd: values.usd ?? 0n }
}
