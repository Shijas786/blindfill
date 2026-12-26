// BlindFill chain adapter for the web UI and the Node scripts. Chain 97 only.
import {
  AbiCoder,
  BrowserProvider,
  Contract,
  FetchRequest,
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
import {
  RPC_URLS, StaleViewError, StaleWalletError, accountsMatch, ensureBscTestnet, guardProvider, safePredicate,
  isModuleLoadError, isUnauthorized, requestAccountAccess, walletErrorMessage, walletErrors,
} from './js/network.js'

export const CHAIN_ID = 97
export { RPC_URLS }
export const EXPLORER = 'https://testnet.bscscan.com'
export const KMS_VERIFIER = '0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB'
/** Zama's official confidential test USDC on BSC testnet. */
export const CUSDC_MOCK = '0xbD875FBC6048461f703691793049Da082CeF9e78'
/** cUSDCMock uses 6 decimals; every amount in this module is a bigint in token units. */
export const UNIT = 1_000_000n
export const STAGES = ['None', 'Submitted', 'Checking', 'Quoting', 'Closed', 'Funded', 'Repaying', 'Repaid', 'Refused', 'NoQuote', 'Expired', 'Released']

const INVOICE =
  'tuple(address supplier, address customer, uint8 stage, uint8 quotes, uint8 winner, uint8 pledge, uint48 window, uint48 quoteDeadline, uint48 pendingSince, address[3] lenders, uint48[3] quotedAt, bytes32 fingerprint, bytes32 amount, bytes32 limit, bytes32 check, bytes32 reason, bytes32 result, bytes32 fee, bytes32 advance, bytes32 outstanding, bytes32 cleared)'

export const BLINDFILL_ABI = [
  'function MAX_PLEDGES() view returns (uint8)',
  'function GRACE() view returns (uint48)',
  'function usd() view returns (address)',
  'function invoiceCount() view returns (uint256)',
  `function invoice(uint256 id) view returns (${INVOICE})`,
  'function quoteOf(uint256 id, uint8 slot) view returns (tuple(bytes32 fee, bytes32 funded, bytes32 eligible, bytes32 refund))',
  'function openPledges(address customer) view returns (uint256 n)',
  'function isAuditor(uint256 id, address auditor) view returns (bool)',
  'function submit(address customer, address[3] lenders, uint48 window, bytes32 fingerprint, bytes32 amount, bytes32 maxFee, bytes proof) returns (uint256 id)',
  'function confirm(uint256 id, bytes32 fingerprint, bytes32 amount, bytes proof)',
  'function decide(uint256 id, uint8 accepted, bytes decryptionProof)',
  'function quote(uint256 id, bytes32 fee, bytes proof)',
  'function close(uint256 id)',
  'function settle(uint256 id, uint8 winner, bytes decryptionProof)',
  'function repay(uint256 id)',
  'function finishRepayment(uint256 id, uint8 cleared, bytes decryptionProof)',
  'function releasePledge(uint256 id)',
  'function addAuditor(uint256 id, address auditor)',
  'function expire(uint256 id)',
  'event Submitted(uint256 indexed id, address indexed supplier, address indexed customer, address[3] lenders, uint48 window)',
  'event Confirmed(uint256 indexed id, bytes32 check, uint256 compared)',
  'event Decided(uint256 indexed id, bool accepted, uint48 quoteDeadline)',
  'event Quoted(uint256 indexed id, uint8 indexed slot, address indexed lender)',
  'event Closed(uint256 indexed id, bytes32 result, uint8 quotes)',
  'event Settled(uint256 indexed id, uint8 winner, address lender)',
  'event RepaymentSent(uint256 indexed id, bytes32 cleared)',
  'event RepaymentChecked(uint256 indexed id, bool cleared)',
  'event PledgeReleased(uint256 indexed id)',
  'event Expired(uint256 indexed id)',
  'event AuditorAdded(uint256 indexed id, address indexed auditor)',
  'error InvalidTerms()',
  'error Unauthorized()',
  'error WrongStage()',
  'error LateQuote()',
  'error AlreadyQuoted()',
  'error TooEarly()',
  'error InvalidResult()',
  'error RegistryFull()',
  'error InvalidKMSSignatures()',
  'error SenderNotAllowedToUseHandle(bytes32 handle, address sender)',
]

/** The part of Zama's cUSDCMock (ERC-7984) this app uses. */
export const CUSDC_ABI = [
  'function decimals() view returns (uint8)',
  'function setOperator(address operator, uint48 until)',
  'function isOperator(address holder, address spender) view returns (bool)',
  'function confidentialBalanceOf(address account) view returns (bytes32)',
  'error ERC7984UnauthorizedSpender(address holder, address spender)',
]

export const TEST_DESK_ABI = [
  'function fill() view returns (address)',
  'function customer() view returns (address)',
  'function lenders(uint256 panel) view returns (address[3] list)',
  'function claimUsdc()',
  'function quoteAndClose(uint256 id)',
]

export const TEST_CUSTOMER_ABI = [
  'function confirm(uint256 id, bytes32 fingerprint, bytes32 amount, bytes proof)',
  'function repay(uint256 id)',
]

export const TEST_LENDER_ABI = ['function quote(uint256 id)']

const KMS_ABI = [
  'function verifyDecryptionEIP712KMSSignatures(bytes32[] handles, bytes decryptedResult, bytes decryptionProof) returns (bool)',
]

const blindFillInterface = new Interface(BLINDFILL_ABI)
const cusdcInterface = new Interface(CUSDC_ABI)
const coder = AbiCoder.defaultAbiCoder()

const FRIENDLY = {
  InvalidTerms: 'Check the addresses and the quote window.',
  Unauthorized: 'This wallet does not have that role on this invoice.',
  WrongStage: 'The invoice has already moved past this step.',
  LateQuote: 'The quote window has closed.',
  AlreadyQuoted: 'This lender already quoted on this invoice.',
  TooEarly: 'Too early: wait for all lenders or the deadline.',
  InvalidResult: 'Invalid published result.',
  RegistryFull: 'This customer already has 64 open pledges.',
  ERC7984UnauthorizedSpender: 'Authorize BlindFill on cUSDCMock first.',
  InvalidKMSSignatures: 'The decryption proof does not match this invoice.',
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

const NULL_MEANS_MISSING = new Set(['eth_getTransactionByHash', 'eth_getTransactionReceipt', 'eth_getBlockByNumber'])

const isRevertAnswer = (error) => {
  const data = error?.data?.data ?? error?.data
  return error?.code === 3 || typeof data === 'string' || /revert/i.test(String(error?.message ?? ''))
}

/**
 * Reads from the first endpoint that answers. A failed request, an error that is not a contract revert,
 * or a missing transaction, receipt or block is retried on the next endpoint. An endpoint must report
 * chain 97 before its answers count. Raw transactions are never resent elsewhere.
 */
class FailoverProvider extends JsonRpcProvider {
  #urls
  #at = 0
  #checked = new Set()

  constructor(urls) {
    super(urls[0], CHAIN_ID, { staticNetwork: true, batchMaxCount: 1 })
    this.#urls = urls
  }

  async #post(url, payload) {
    const request = new FetchRequest(url)
    request.timeout = 10_000
    request.setThrottleParams({ maxAttempts: 2 })
    request.setHeader('content-type', 'application/json')
    request.body = JSON.stringify(payload)
    const response = await request.send()
    response.assertOk()
    return [].concat(response.bodyJson)
  }

  async #check(url) {
    if (this.#checked.has(url)) return
    const [answer] = await this.#post(url, { jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] })
    if (Number(answer?.result) !== CHAIN_ID) throw new Error('RPC is not BSC testnet (97).')
    this.#checked.add(url)
  }

  async _send(payload) {
    const calls = [].concat(payload)
    const once = calls.some((c) => c.method === 'eth_sendRawTransaction')
    const start = this.#at
    let missing = null
    let failed = null
    let last
    for (let i = 0; i < this.#urls.length; i++) {
      const at = (start + i) % this.#urls.length
      const url = this.#urls[at]
      try {
        await this.#check(url)
      } catch (error) {
        last = error
        continue
      }
      try {
        const answers = await this.#post(url, payload)
        if (!once && answers.some((a) => a?.error && !isRevertAnswer(a.error))) {
          failed ??= answers
          continue
        }
        if (calls.some((c, n) => NULL_MEANS_MISSING.has(c.method) && answers[n]?.result === null)) {
          missing ??= answers
          continue
        }
        this.#at = at
        return answers
      } catch (error) {
        if (once) throw error
        last = error
      }
    }
    if (missing ?? failed) return missing ?? failed
    throw last
  }
}

export function readProvider(rpc = RPC_URLS) {
  const urls = [].concat(rpc)
  if (urls.length > 1) return new FailoverProvider(urls)
  return new JsonRpcProvider(urls[0], CHAIN_ID, { staticNetwork: true, batchMaxCount: 1 })
}

/**
 * Asks the node for its chain id. A staticNetwork provider never does this on
 * its own, so callers must check before trusting any read.
 */
export async function assertChain(provider) {
  const id = BigInt(await provider.send('eth_chainId', []))
  if (id !== BigInt(CHAIN_ID)) throw new Error('RPC is not BSC testnet (97).')
}

export async function checkedProvider(rpc = RPC_URLS) {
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

export function toUnits(value) {
  const n = BigInt(value)
  if (n < 0n || n >= 2n ** 64n) throw new Error('Amount out of range.')
  return n
}

/**
 * Same letters, digits and order give the same text, so "inv-1042 " and "INV 1042" are one invoice.
 */
export const normalizeRef = (text) =>
  String(text ?? '')
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[^\p{L}\p{N}]/gu, '')

/**
 * 128-bit invoice fingerprint. The supplier's business name goes in, not its wallet, so pledging again
 * from a second wallet still gives the same fingerprint. It is only ever sent encrypted.
 */
export function invoiceFingerprint({ customer, supplierName, number }) {
  const parts = [normalizeRef(supplierName), normalizeRef(number)]
  if (parts.some((p) => !p)) throw new Error('Enter the supplier name and the invoice number.')
  const hash = keccak256(coder.encode(['string', 'address', 'string', 'string'], ['blindfill/v1', getAddress(customer), ...parts]))
  return BigInt(hash.slice(0, 34))
}

const u64 = (value) => ({ type: 'euint64', value: toUnits(value) })
const u128 = (value) => ({ type: 'euint128', value: BigInt(value) })

/** Encrypts values together: returns one handle per value, then the proof they share. */
async function encrypt(sdk, contractAddress, userAddress, ...values) {
  const { encryptedValues, inputProof } = await sdk.encrypt({ contractAddress, userAddress, values })
  return [...encryptedValues, inputProof]
}

/** Arguments for submit(): supplier's fingerprint, amount and highest fee. */
export const encryptInvoice = (sdk, contract, user, { fingerprint, amount, maxFee }) =>
  encrypt(sdk, contract, user, u128(fingerprint), u64(amount), u64(maxFee))

/** Arguments for confirm(): the customer's own fingerprint and amount. */
export const encryptConfirmation = (sdk, contract, user, { fingerprint, amount }) =>
  encrypt(sdk, contract, user, u128(fingerprint), u64(amount))

export const encryptFee = (sdk, contract, user, fee) => encrypt(sdk, contract, user, u64(fee))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Public decryption of one small result (the check, the winning slot or the repayment), retried while the coprocessor catches up. An optional
 * `viewCurrent` predicate is checked around every attempt; once it fails, StaleViewError is thrown.
 */
export async function decryptResult(sdk, handle, { attempts = 36, delayMs = 5000, onStatus, viewCurrent } = {}) {
  if (!handle || handle === ZeroHash) throw new Error('There is no public result yet.')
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
      const [value] = coder.decode(['uint8'], abiEncodedClearValues)
      result = { value: Number(value), proof: decryptionProof }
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
  for (const e of walletErrors(error)) if (STALE_CODES.has(e.code)) return e
  return null
}

function isMissingRevertEstimate(error) {
  for (const e of walletErrors(error)) {
    if (
      isError(e, 'CALL_EXCEPTION') &&
      e.data == null &&
      !e.revert &&
      (e.action === 'estimateGas' || /missing revert data/i.test(String(e.shortMessage ?? e.message ?? '')))
    ) {
      return true
    }
  }
  return false
}

export function errorMessage(error) {
  const stale = staleCause(error)
  if (stale) return stale.message || new StaleWalletError().message
  for (const e of walletErrors(error)) {
    const data = e.data ?? e.info?.error?.data ?? e.error?.data
    if (typeof data === 'string' && data.length >= 10) {
      for (const iface of [blindFillInterface, cusdcInterface]) {
        try {
          const parsed = iface.parseError(data)
          if (parsed) return FRIENDLY[parsed.name] ?? parsed.name
        } catch {}
      }
    }
    if (e.revert?.name) return FRIENDLY[e.revert.name] ?? e.revert.name
  }
  const walletMessage = walletErrorMessage(error)
  if (walletMessage) return walletMessage
  if (isMissingRevertEstimate(error)) {
    return 'BSC testnet could not estimate gas for this transaction. Check that your wallet is on BSC testnet (97) with tBNB for gas and try again.'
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
 * Independently re-checks a published invoice run against BSC testnet: who took part, what each
 * transaction did, and that Zama's KMS signed every published result.
 * Read-only: no wallet, no keys, no writes. Never throws. When the RPC or the KMS verifier cannot be
 * reached the result is `{ ok: false, unavailable: true, error }`: not verified, but not a mismatch.
 */
export async function verifyEvidence(record, { rpc = RPC_URLS } = {}) {
  const checks = []
  const provider = readProvider(rpc)
  try {
    const d = evidence.deployment
    check(checks, 'Deployment is published', d)
    check(checks, 'Record is for BSC testnet (97)', record?.chainId === CHAIN_ID)
    check(checks, 'Record targets the published contract', sameAddress(record?.contract, d.blindFill))
    const rpcChain = await net('read the RPC chain id', async () => BigInt(await provider.send('eth_chainId', [])))
    check(checks, 'RPC is BSC testnet (97)', rpcChain === BigInt(CHAIN_ID))

    const fill = new Contract(d.blindFill, BLINDFILL_ABI, provider)
    const kms = new Contract(KMS_VERIFIER, KMS_ABI, provider)
    const id = BigInt(record.invoiceId)
    const [code, usd, v] = await net('read the contract and the invoice', () =>
      Promise.all([provider.getCode(d.blindFill), fill.usd(), fill.invoice(id)]),
    )
    check(checks, 'Contract runtime code matches pinned hash', keccak256(code) === d.runtimeHash)
    check(checks, 'Contract pays in Zama’s cUSDCMock', sameAddress(usd, CUSDC_MOCK))
    const stage = STAGES[Number(v.stage)]
    const { outcome, winner } = record
    check(checks, 'Supplier and customer match', sameAddress(v.supplier, record.supplier) && sameAddress(v.customer, record.customer))
    check(
      checks,
      'Invited lenders match',
      Array.isArray(record.lenders) && record.lenders.length === 3 && record.lenders.every((a, i) => sameAddress(a, v.lenders[i])),
    )
    const funded = outcome === 'funded'
    check(checks, 'Record outcome is funded or refused', funded || outcome === 'refused')
    check(checks, 'On-chain stage matches the outcome', funded ? ['Funded', 'Repaying', 'Repaid', 'Released'].includes(stage) : stage === 'Refused')
    check(checks, 'On-chain winner matches the record', Number(v.winner) === winner && (funded ? winner >= 1 && winner <= 3 : winner === 0))

    let last = 0
    let lastIndex = -1
    /** Loads one step's transaction and returns its BlindFill event for this invoice. */
    const step = async (label, hash, event, to) => {
      const [tx, receipt] = await net(`read the ${label} transaction`, () =>
        Promise.all([provider.getTransaction(hash), provider.getTransactionReceipt(hash)]),
      )
      check(checks, `${label} transaction succeeded`, receipt?.status === 1 && receipt.hash === hash.toLowerCase() &&
        tx?.hash === receipt.hash && tx.blockHash === receipt.blockHash && to.some((a) => sameAddress(tx.to, a)))
      const ev = parseLogs(receipt, d.blindFill).find((l) => l.name === event && l.args.id === id)
      check(checks, `${label} acted on this invoice, in order`, ev &&
        (receipt.blockNumber > last || (receipt.blockNumber === last && receipt.index > lastIndex)))
      last = receipt.blockNumber
      lastIndex = receipt.index
      return { tx, args: ev.args, receipt }
    }
    /** Checks the KMS signatures a step submitted for one stored result handle. */
    const signed = async (label, tx, handle, value) => {
      const proof = fill.interface.parseTransaction({ data: tx.data })?.args.decryptionProof
      let ok = false
      try {
        ok = await net('call the Zama KMS verifier', () =>
          kms.verifyDecryptionEIP712KMSSignatures.staticCall([handle], coder.encode(['uint8'], [value]), proof),
        )
      } catch (error) {
        if (error instanceof Unavailable) throw error
      }
      check(checks, `Zama KMS signatures prove ${label}`, ok === true)
    }

    const { txs } = record
    check(checks, 'Repayment evidence matches the final stage', stage === 'Repaid'
      ? Boolean(txs.repay && txs.release)
      : !txs.repay && !txs.release)
    const submit = await step('Submit', txs.submit, 'Submitted', [d.blindFill])
    check(checks, 'Supplier sent the invoice', sameAddress(submit.tx.from, v.supplier))
    const confirm = await step('Confirm', txs.confirm, 'Confirmed', [d.blindFill, d.testCustomer])
    check(checks, 'Check result handle matches', confirm.args.check === v.check)
    const decide = await step('Decide', txs.decide, 'Decided', [d.blindFill])
    check(checks, 'Published decision matches', decide.args.accepted === funded)
    await signed(funded ? 'the invoice was accepted' : 'the invoice was refused', decide.tx, v.check, funded ? 1 : 0)

    if (funded) {
      const close = await step('Quote and close', txs.close, 'Closed', [d.blindFill, d.testDesk])
      check(checks, 'Winning slot handle matches', close.args.result === v.result && Number(close.args.quotes) === Number(v.quotes))
      const settle = await step('Settle', txs.settle, 'Settled', [d.blindFill])
      check(
        checks,
        'Settlement names the winning lender',
        Number(settle.args.winner) === winner && sameAddress(settle.args.lender, v.lenders[winner - 1]),
      )
      await signed('the winning slot', settle.tx, v.result, winner)
      if (txs.release) {
        const repay = await step('Repay', txs.repay, 'RepaymentSent', [d.blindFill, d.testCustomer])
        check(checks, 'Repayment handle matches the final attempt', repay.args.cleared === v.cleared)
        const release = await step('Release', txs.release, 'RepaymentChecked', [d.blindFill])
        check(checks, 'Repayment cleared and the pledge was released', release.args.cleared === true && stage === 'Repaid')
        await signed('the repayment cleared', release.tx, v.cleared, 1)
      }
    }
    return { ok: true, invoiceId: String(id), winner, outcome, block: last, checks }
  } catch (error) {
    const failed = checks.find((c) => !c.ok)
    const unavailable = !failed && error instanceof Unavailable
    return {
      ok: false,
      ...(unavailable ? { unavailable: true, reason: error.detail } : {}),
      invoiceId: record?.invoiceId != null ? String(record.invoiceId) : null,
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

export function parseLogs(receipt, address) {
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
export async function connectWallet(ethereum = globalThis.window?.ethereum, { requestAccounts = true, switchNetwork = requestAccounts, address } = {}) {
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
    if (switchNetwork) await ensureBscTestnet(ethereum, { rpcUrl: RPC_URLS[0], explorerUrl: EXPLORER })
    else if (Number(await ethereum.request({ method: 'eth_chainId' })) !== CHAIN_ID) {
      throw new Error('Switch your wallet to BSC testnet (97), then reconnect.')
    }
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

export function canRenewAccess(error) {
  return Boolean(session.active?.ethereum.isMetaMask && isUnauthorized(error))
}

/** Renew only account access. The user must initiate a new transaction separately. */
export async function renewAccess(viewCurrent) {
  const s = requireSession()
  await assertLive(s)
  if (!viewCurrent()) throw new StaleViewError()
  await requestAccountAccess(s.ethereum)
  await assertLive(s)
}

/**
 * Test counterparties retired on 2026-12-22. Invoices 1-24 were run against them; they stay
 * onchain, so those invoices keep their one-wallet confirm, quote and repay controls.
 */
export const RETIRED_PARTIES = Object.freeze({
  desk: '0x138645EF4E898A3894115a4feA47cE079D4608Ca',
  customer: '0x50f8eAB4655A93e278A319FD72566360F7990010',
  lenders: Object.freeze([
    '0xd8602EC3c17846401dCEa269763006FFfA106CBB', '0xaD82745F8451532B9E5F0752Dc57f21cc830fEf1', '0xDc7E157bF0c72E0753d16EAC4fCB29404eB0853f',
    '0xf78d4d533d43693aE78B6C3539a281dD154C1678', '0x70710a7A0374e4a193BfFb14a10CEec022ad118E', '0x16a91d039eA25C79e4b58B9738D959881FCfA337',
  ]),
})

/** Every test customer or lender address, current and retired. */
export function testPartySet(d) {
  const customers = [d?.testCustomer, RETIRED_PARTIES.customer].filter(Boolean)
  const lenders = [...(d?.testLenders ?? []).flat(), ...RETIRED_PARTIES.lenders]
  return { customers, lenders }
}

export function contracts(runner) {
  const d = requireDeployment()
  return {
    d,
    fill: new Contract(d.blindFill, BLINDFILL_ABI, runner),
    usd: new Contract(d.usd, CUSDC_ABI, runner),
    desk: new Contract(d.testDesk, TEST_DESK_ABI, runner),
    testCustomer: new Contract(d.testCustomer, TEST_CUSTOMER_ABI, runner),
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
    const out = new Error(errorMessage(error), !tx && isModuleLoadError(error) ? { cause: error } : undefined)
    // Callers tell a refused stale request apart from a real failure by its code.
    const stale = staleCause(error)
    if (stale) out.code = stale.code
    else if (!tx && isUnauthorized(error)) out.code = 4100
    throw out
  }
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
 * Signer and view checkpoint for one invoice action. Without `viewCurrent` this is the session signer, as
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

/**
 * Runs one write on an invoice. Every invoice action accepts an optional `viewCurrent()` predicate: it is
 * re-checked after each await and at the wallet boundary, and once it returns false the action stops with
 * StaleViewError (code 'STALE_VIEW') before any wallet prompt.
 */
async function invoiceWrite({ onStatus, viewCurrent } = {}, makeTx) {
  const s = requireSession()
  const op = operation(s, viewCurrent)
  try {
    op.check()
    const receipt = await dispatch(s, onStatus, () => makeTx({ ...contracts(op.signer), s, op, onStatus }), op)
    return { hash: receipt.hash, receipt }
  } finally {
    op.close()
  }
}

/** Publishes one KMS-signed result: reads its handle at `stage`, fetches the proof, sends `method`. */
async function publish(id, options, stage, handle, method) {
  let value
  const { hash } = await invoiceWrite(options, async ({ fill, s, op, onStatus }) => {
    const v = await fill.invoice(BigInt(id))
    op.check()
    if (STAGES[Number(v.stage)] !== stage) throw new Error(FRIENDLY.WrongStage)
    const result = await decryptResult(s.sdk, v[handle], { onStatus, viewCurrent: op.viewCurrent })
    value = result.value
    op.check()
    return fill[method](BigInt(id), value, result.proof)
  })
  return { hash, value }
}

async function requireOperator({ usd, d, s, op }) {
  if (!(await usd.isOperator(s.address, d.blindFill))) throw new Error(FRIENDLY.ERC7984UnauthorizedSpender)
  op.check()
}

async function estimateFallbackGas({ to, from, data, fallbackGas }) {
  let provider
  try {
    provider = await checkedProvider()
    const est = await provider.estimateGas({ to, from, data })
    const padded = (est * 125n) / 100n
    return padded > fallbackGas ? padded : fallbackGas
  } catch (error) {
    if (isRevert(error)) throw error
    return fallbackGas
  } finally {
    provider?.destroy()
  }
}

async function sendWithGasFallback(sendFn, { to, from, data, fallbackGas, s, op }) {
  try {
    return await sendFn()
  } catch (error) {
    if (staleCause(error) || !isMissingRevertEstimate(error)) throw error
    await assertLive(s)
    op.check()
    const gasLimit = await estimateFallbackGas({ to, from, data, fallbackGas })
    await assertLive(s)
    op.check()
    return sendFn({ gasLimit })
  }
}

/** Claims the fixed public amount of Zama's test USDC, wrapped into cUSDCMock. */
export const claimUsdc = (options) =>
  invoiceWrite(options, ({ desk, d, s, op }) =>
    sendWithGasFallback(
      (overrides) => (overrides ? desk.claimUsdc(overrides) : desk.claimUsdc()),
      { to: d.testDesk, from: s.address, data: desk.interface.encodeFunctionData('claimUsdc'), fallbackGas: 700_000n, s, op },
    ))

/** Let BlindFill pull this wallet's cUSDCMock for a day, or stop it. */
export const authorize = (options) =>
  invoiceWrite(options, ({ usd, d, s, op }) => {
    const until = Math.floor(Date.now() / 1000) + 86_400
    return sendWithGasFallback(
      (overrides) => (overrides ? usd.setOperator(d.blindFill, until, overrides) : usd.setOperator(d.blindFill, until)),
      { to: d.usd, from: s.address, data: usd.interface.encodeFunctionData('setOperator', [d.blindFill, until]), fallbackGas: 150_000n, s, op },
    )
  })
export const revoke = (options) => invoiceWrite(options, ({ usd, d }) => usd.setOperator(d.blindFill, 0))

export async function isAuthorized() {
  const { address } = requireSession()
  const provider = await checkedProvider()
  try {
    const { usd, d } = contracts(provider)
    return await usd.isOperator(address, d.blindFill)
  } finally {
    provider.destroy()
  }
}

export async function hasConfidentialBalance() {
  const { address } = requireSession()
  const provider = await checkedProvider()
  try {
    const { usd } = contracts(provider)
    return (await usd.confidentialBalanceOf(address)) !== ZeroHash
  } finally {
    provider.destroy()
  }
}

export async function readGasBalance() {
  const { address } = requireSession()
  const provider = await checkedProvider()
  try {
    return await provider.getBalance(address)
  } finally {
    provider.destroy()
  }
}

/** Supplier: encrypt one invoice in this browser and submit it. */
export async function submitInvoice({ customer, lenders, supplierName, number, amount, maxFee, windowSeconds = 900 }, options) {
  const to = getAddress(customer)
  const list = lenders.map((a) => getAddress(a))
  if (list.length !== 3 || new Set(list).size !== 3) throw new Error('Invite three different lenders.')
  const fingerprint = invoiceFingerprint({ customer: to, supplierName, number })
  const { hash, receipt } = await invoiceWrite(options, async ({ fill, d, s, op, onStatus }) => {
    onStatus?.('Encrypting the invoice in this browser')
    const args = await encryptInvoice(s.sdk, d.blindFill, s.address, { fingerprint, amount, maxFee })
    op.check()
    return fill.submit(to, list, windowSeconds, ...args)
  })
  const { d } = contracts(null)
  return { hash, invoiceId: String(parseLogs(receipt, d.blindFill).find((l) => l.name === 'Submitted').args.id) }
}

/**
 * Customer: confirm from its own books. For an existing invoice with a legacy customer contract, the
 * supplier's wallet enters the customer copy instead.
 */
export const confirmInvoice = (id, { supplierName, number, amount, legacyCustomer = false }, options) =>
  invoiceWrite(options, async ({ fill, testCustomer, d, s, op, onStatus }) => {
    onStatus?.('Encrypting the customer’s copy in this browser')
    let target = testCustomer
    let books = legacyCustomer ? d.testCustomer : s.address
    if (legacyCustomer) {
      books = (await fill.invoice(BigInt(id))).customer
      op.check()
      if (!sameAddress(books, d.testCustomer)) target = new Contract(books, TEST_CUSTOMER_ABI, testCustomer.runner)
    }
    const fingerprint = invoiceFingerprint({ customer: books, supplierName, number })
    const args = await encryptConfirmation(s.sdk, legacyCustomer ? books : d.blindFill, s.address, { fingerprint, amount })
    op.check()
    return (legacyCustomer ? target : fill).confirm(BigInt(id), ...args)
  })

/** Anyone: publish whether the invoice was accepted (1) or refused (0). */
export const publishDecision = (id, options) => publish(id, options, 'Checking', 'check', 'decide')

/** Lender: post one sealed fee and escrow the full invoice amount. */
export const quoteFee = (id, fee, options) =>
  invoiceWrite(options, async (c) => {
    const v = await c.fill.invoice(BigInt(id))
    c.op.check()
    const slot = v.lenders.findIndex((a) => sameAddress(a, c.s.address))
    if (slot < 0) throw new Error(FRIENDLY.Unauthorized)
    if (STAGES[Number(v.stage)] !== 'Quoting') throw new Error(FRIENDLY.WrongStage)
    if (v.quotedAt[slot] !== 0n) throw new Error(FRIENDLY.AlreadyQuoted)
    await requireOperator(c)
    c.onStatus?.('Encrypting the fee in this browser')
    const args = await encryptFee(c.s.sdk, c.d.blindFill, c.s.address, fee)
    c.op.check()
    return c.fill.quote(BigInt(id), ...args)
  })

/** Complete quotes for invoices submitted with legacy lender contracts. */
export const quoteWithTestLenders = (id, options) =>
  invoiceWrite(options, async ({ fill, desk, d, op }) => {
    const v = await fill.invoice(BigInt(id))
    op.check()
    const waiting = v.lenders.filter((_, i) => v.quotedAt[i] === 0n)
    if (!waiting.length) return fill.close(BigInt(id))
    if (waiting.length < v.lenders.length) {
      return new Contract(waiting[0], TEST_LENDER_ABI, desk.runner).quote(BigInt(id))
    }
    const current = new Set(d.testLenders.flat().map((a) => a.toLowerCase()))
    const target = v.lenders.every((a) => current.has(a.toLowerCase()))
      ? desk
      : new Contract(RETIRED_PARTIES.desk, TEST_DESK_ABI, desk.runner)
    return target.quoteAndClose(BigInt(id))
  })
export const closeQuotes = (id, options) => invoiceWrite(options, ({ fill }) => fill.close(BigInt(id)))

/** Anyone: publish the winning slot, pay the supplier and refund the other lenders. */
export const settleInvoice = (id, options) => publish(id, options, 'Closed', 'result', 'settle')

export const repayInvoice = (id, { legacyCustomer = false } = {}, options) =>
  invoiceWrite(options, async (c) => {
    if (legacyCustomer) {
      const books = (await c.fill.invoice(BigInt(id))).customer
      c.op.check()
      const target = sameAddress(books, c.d.testCustomer) ? c.testCustomer : new Contract(books, TEST_CUSTOMER_ABI, c.testCustomer.runner)
      return target.repay(BigInt(id))
    }
    await requireOperator(c)
    return c.fill.repay(BigInt(id))
  })

/** Anyone: publish whether the repayment cleared; if it did, the pledge is released. */
export const finishRepayment = (id, options) => publish(id, options, 'Repaying', 'cleared', 'finishRepayment')
export const releasePledge = (id, options) => invoiceWrite(options, ({ fill }) => fill.releasePledge(BigInt(id)))
export const expireInvoice = (id, options) => invoiceWrite(options, ({ fill }) => fill.expire(BigInt(id)))

/** Supplier: let `auditor` decrypt the amount, fee and payout of one funded invoice. Permanent. */
export const addAuditor = (id, auditor, options) =>
  invoiceWrite(options, ({ fill }) => fill.addAuditor(BigInt(id), getAddress(auditor)))

/** Public view of an invoice. Works without a wallet. `chainTime` is the latest block's time in seconds. */
export async function readInvoice(id, { rpc = RPC_URLS } = {}) {
  const provider = await checkedProvider(rpc)
  try {
    const { fill, d } = contracts(provider)
    const [v, latest] = await Promise.all([fill.invoice(BigInt(id)), provider.getBlock('latest')])
    if (Number(v.stage) === 0) return null
    const chainTime = Number(latest?.timestamp)
    if (!Number.isSafeInteger(chainTime) || chainTime <= 0) throw new Error('Could not read the latest BSC testnet block.')
    const me = connectedAddress()
    const slot = me ? v.lenders.findIndex((a) => sameAddress(a, me)) + 1 : 0
    const role = sameAddress(v.supplier, me)
      ? 'supplier'
      : sameAddress(v.customer, me)
        ? 'customer'
        : slot
          ? 'lender'
          : me && Number(v.winner) > 0 && (await fill.isAuditor(BigInt(id), me))
            ? 'auditor'
            : 'observer'
    return {
      invoiceId: String(id),
      stage: STAGES[Number(v.stage)],
      supplier: v.supplier,
      customer: v.customer,
      lenders: [...v.lenders],
      quotedAt: v.quotedAt.map(Number),
      repaymentAttempted: v.cleared !== ZeroHash,
      quotes: Number(v.quotes),
      winner: Number(v.winner),
      quoteDeadline: Number(v.quoteDeadline),
      pendingSince: Number(v.pendingSince),
      chainTime,
      testCustomer: testPartySet(d).customers.some((a) => sameAddress(a, v.customer)),
      testLenders: v.lenders.every((a) => testPartySet(d).lenders.some((b) => sameAddress(a, b))),
      role,
      slot,
    }
  } finally {
    provider.destroy()
  }
}

/** Decrypts handles the SDK's wallet may read (asks for a signature). Missing handles are left out. */
export async function decryptHandles(sdk, contractAddress, entries) {
  const live = entries.filter(([, handle]) => handle && handle !== ZeroHash)
  if (!live.length) return {}
  const clear = await sdk.decryption.decryptValues(live.map(([, encryptedValue]) => ({ encryptedValue, contractAddress })))
  return Object.fromEntries(live.map(([key, handle]) => [key, BigInt(clear[handle])]))
}

export function viewEntries(v, { address, slot, accepted, auditor, quote }) {
  const supplier = sameAddress(v.supplier, address)
  const decided = v.check !== ZeroHash
  let entries
  if (supplier) {
    const won = Number(v.winner) > 0
    return [['amount', v.amount], ['limit', v.limit], ['reason', decided && v.reason], ['fee', won && v.fee], ['advance', won && v.advance]]
  } else if (sameAddress(v.customer, address)) {
    entries = [['reason', decided && v.reason]]
  } else if (slot) {
    const q = quote ?? {}
    entries = [['amount', accepted && v.amount], ['myFee', q.fee], ['escrowed', q.funded], ['returned', q.refund], ['advance', Number(v.winner) === slot && v.advance]]
  } else {
    entries = []
  }
  if (auditor && !supplier) {
    for (const [key, handle] of [['amount', v.amount], ['fee', v.fee], ['advance', v.advance]]) {
      const index = entries.findIndex(([entryKey]) => entryKey === key)
      if (index < 0) {
        const advanceIndex = key === 'fee' ? entries.findIndex(([entryKey]) => entryKey === 'advance') : -1
        entries.splice(advanceIndex < 0 ? entries.length : advanceIndex, 0, [key, handle])
      } else if (!entries[index][1]) {
        entries[index] = [key, handle]
      }
    }
  }
  return entries
}

/** What the connected wallet alone may read on one invoice, in token units. */
export async function readMyView(id) {
  const s = requireSession()
  const { d, fill } = contracts(s.signer)
  const v = await fill.invoice(BigInt(id))
  const won = Number(v.winner) > 0
  const slot = v.lenders.findIndex((a) => sameAddress(a, s.address)) + 1
  let role = 'observer'
  if (sameAddress(v.supplier, s.address)) {
    role = 'supplier'
  } else if (sameAddress(v.customer, s.address)) {
    role = 'customer'
  } else if (slot) {
    role = 'lender'
  }
  const quote = role === 'lender' ? await fill.quoteOf(BigInt(id), slot) : undefined
  const accepted = !['Submitted', 'Checking', 'Refused'].includes(STAGES[Number(v.stage)]) && Number(v.quoteDeadline) > 0
  const auditor = won && !sameAddress(v.supplier, s.address) && await fill.isAuditor(BigInt(id), s.address)
  if (role === 'observer' && auditor) role = 'auditor'
  const entries = viewEntries(v, { address: s.address, slot, accepted, auditor, quote })
  const values = await privateRead(s, () => decryptHandles(s.sdk, d.blindFill, entries))
  return { role, ...values }
}

/** The connected wallet's cUSDCMock balance, in token units. */
export async function readMyBalance() {
  const s = requireSession()
  const { usd, d } = contracts(s.signer)
  const handle = await usd.confidentialBalanceOf(s.address)
  return (await privateRead(s, () => decryptHandles(s.sdk, d.usd, [['usd', handle]]))).usd ?? 0n
}

// ----------------------------------------------------------------- live verify

/** Endpoints that answer log queries and, for the first two, reads at past blocks. */
export const HISTORY_RPC_URLS = Object.freeze([
  RPC_URLS[0],
  'https://97.rpc.thirdweb.com',
  'https://bnb-testnet.api.onfinality.io/public',
])

/**
 * The first block in [from, head] where `holds` is true, for a condition that stays true once met and is
 * true at `head`. With `near`, probes outwards from `from` first, which is cheaper when the answer is close.
 */
async function firstBlock(from, head, holds, near = true) {
  let low = from
  let high = head
  for (let step = 1, probe = from; near && probe < head; step *= 4, probe = Math.min(head, from + step)) {
    if (await holds(probe)) {
      high = probe
      break
    }
    low = probe + 1
  }
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (await holds(middle)) high = middle
    else low = middle + 1
  }
  return low
}

/**
 * Checks one invoice against BSC testnet, step by step, without a wallet and without published receipts:
 * reads at past blocks locate the block of each step, the contract's event there names the transaction,
 * and Zama's KMS verifier re-checks each published result. Never throws. Each step is `verified`,
 * `unverified` (the evidence is missing or does not match), `pending` or `none` (did not happen).
 */
export async function verifyInvoice(id, { rpc = HISTORY_RPC_URLS, onStatus } = {}) {
  const d = evidence.deployment
  const provider = readProvider(rpc)
  const fill = new Contract(d.blindFill, BLINDFILL_ABI, provider)
  const kms = new Contract(KMS_VERIFIER, KMS_ABI, provider)
  const key = BigInt(id)
  const steps = []
  const result = { invoiceId: String(id), stage: null, block: null, testCustomer: false, steps }
  try {
    onStatus?.('Reading the contract and the invoice')
    const head = await provider.getBlockNumber()
    const [code, usd, v] = await Promise.all([provider.getCode(d.blindFill), fill.usd(), fill.invoice(key, { blockTag: head })])
    const stage = STAGES[Number(v.stage)]
    Object.assign(result, {
      stage,
      block: head,
      testCustomer: testPartySet(d).customers.some((a) => sameAddress(a, v.customer)),
    })
    if (stage === 'None') return { ...result, ok: false, error: 'Invoice not found.' }
    if (keccak256(code) !== d.runtimeHash || !sameAddress(usd, CUSDC_MOCK)) {
      return { ...result, ok: false, error: 'The contract at the published address does not match the published code.' }
    }

    const cache = new Map([[head, v]])
    const at = async (block) => {
      if (!cache.has(block)) cache.set(block, await fill.invoice(key, { blockTag: block }))
      return cache.get(block)
    }
    const stageAt = async (block) => Number((await at(block)).stage)
    let cursor = d.block

    /** The transaction whose `name` event changed this invoice in the first block where `holds`. */
    const find = async (name, holds) => {
      const block = await firstBlock(cursor, head, holds, cursor !== d.block)
      const logs = await provider.getLogs({
        address: d.blindFill,
        topics: blindFillInterface.encodeFilterTopics(name, [key]),
        fromBlock: block,
        toBlock: block,
      })
      const log = logs.at(-1)
      const receipt = log && await provider.getTransactionReceipt(log.transactionHash)
      const event = receipt?.status === 1 && parseLogs(receipt, d.blindFill).findLast((l) => l.name === name && l.args.id === key)
      if (!event) throw new Error(`No ${name} record was returned for block ${block}.`)
      cursor = block
      return { hash: receipt.hash, args: event.args }
    }
    /** Re-checks the KMS signatures a transaction submitted for one stored result. */
    const signed = async (hash, handle, value) => {
      const tx = await provider.getTransaction(hash)
      const proof = tx && fill.interface.parseTransaction({ data: tx.data })?.args.decryptionProof
      const ok = proof && await kms.verifyDecryptionEIP712KMSSignatures.staticCall([handle], coder.encode(['uint8'], [value]), proof)
      if (ok !== true) throw new Error('The Zama KMS signatures could not be confirmed.')
    }
    const step = async (stepKey, title, run) => {
      onStatus?.(`Checking: ${title.toLowerCase()}`)
      const entry = { key: stepKey, title, status: 'unverified', detail: '', txs: [] }
      steps.push(entry)
      const add = async (label, name, holds) => {
        const found = await find(name, holds)
        entry.txs.push({ label, hash: found.hash })
        return found
      }
      try {
        const [status, detail] = await run(add)
        Object.assign(entry, { status, detail })
      } catch (error) {
        entry.detail = errorMessage(error)
      }
    }

    const accepted = Number(v.quoteDeadline) > 0
    const winner = Number(v.winner)
    const expiredCheck = stage === 'Expired' && !accepted

    await step('submit', 'Invoice submitted', async (add) => {
      const { args } = await add('Submission', 'Submitted', async (b) => (await stageAt(b)) !== 0)
      if (!sameAddress(args.supplier, v.supplier) || !sameAddress(args.customer, v.customer)) {
        throw new Error('The submission names different parties.')
      }
      return ['verified', 'The supplier submitted encrypted terms naming this customer and three lenders.']
    })

    await step('confirm', 'Customer confirmation', async (add) => {
      if (stage === 'Submitted') return ['pending', 'The customer has not confirmed this invoice.']
      const { args } = await add('Confirmation', 'Confirmed', async (b) => (await stageAt(b)) !== 1)
      if (args.check !== v.check) throw new Error('The confirmation produced a different check.')
      const who = result.testCustomer
        ? 'This historical invoice used a test customer contract: the supplier’s wallet entered the customer copy, so it is not independent confirmation.'
        : 'The customer wallet sent its own encrypted copy.'
      return ['verified', `${who} It was compared with ${args.compared} open pledge(s).`]
    })

    await step('decision', accepted ? 'Acceptance' : 'Acceptance or refusal', async (add) => {
      if (stage === 'Submitted') return ['pending', 'Waiting for the customer.']
      if (stage === 'Checking') return ['pending', 'Proof pending: the signed accept or refuse result is not published yet.']
      if (expiredCheck) {
        await add('Expiry', 'Expired', async (b) => (await stageAt(b)) === 10)
        return ['none', 'No decision: the invoice expired while waiting for the signed result.']
      }
      const { hash, args } = await add('Decision', 'Decided', async (b) => (await stageAt(b)) > 2)
      if (args.accepted !== accepted) throw new Error('The published decision does not match the invoice.')
      await signed(hash, v.check, accepted ? 1 : 0)
      return ['verified', accepted
        ? 'Accepted: the copies matched and were not already pledged. Zama KMS signatures match.'
        : 'Refused: a mismatch or an existing pledge. Zama KMS signatures match. The reason is private.']
    })

    await step('funding', 'Funding', async (add) => {
      if (stage === 'Refused' || expiredCheck) return ['none', 'No lender funded this invoice.']
      if (['Submitted', 'Checking'].includes(stage)) return ['pending', 'Not open for quotes yet.']
      if (stage === 'Quoting') return ['pending', `${v.quotes} of 3 lenders have quoted. Nothing is funded yet.`]
      const closed = await add('Quotes closed', 'Closed', async (b) => (await stageAt(b)) > 3)
      if (closed.args.result !== v.result) throw new Error('Closing produced a different result.')
      if (stage === 'Closed') return ['pending', 'Proof pending: the winning lender is not published yet.']
      if (stage === 'Expired') {
        await add('Expiry', 'Expired', async (b) => (await stageAt(b)) === 10)
        return ['none', 'The invoice expired before a winner was published. No lender funded it.']
      }
      const { hash, args } = await add('Settlement', 'Settled', async (b) => (await stageAt(b)) > 4)
      if (Number(args.winner) !== winner) throw new Error('Settlement names a different winner.')
      await signed(hash, v.result, winner)
      return winner
        ? ['verified', `Lender ${winner} won and paid the supplier. Zama KMS signatures match the winning slot.`]
        : ['verified', 'No quote qualified, so no lender funded this invoice. Zama KMS signatures match.']
    })

    await step('repayment', 'Repayment', async (add) => {
      if (['Refused', 'NoQuote', 'Expired'].includes(stage)) return ['none', 'Nothing was funded, so nothing is owed here.']
      if (stage === 'Funded' && v.cleared === ZeroHash) return ['pending', 'No repayment has been sent through BlindFill.']
      if (stage === 'Released') {
        await add('Release', 'PledgeReleased', async (b) => (await stageAt(b)) === 11)
        return ['unverified', 'The winning lender released the pledge without proof of payment.']
      }
      if (!['Funded', 'Repaying', 'Repaid'].includes(stage)) return ['pending', 'Nothing to repay yet.']
      const sent = await add('Payment sent', 'RepaymentSent', async (b) => (await at(b)).cleared === v.cleared)
      if (sent.args.cleared !== v.cleared) throw new Error('The payment produced a different result.')
      if (stage === 'Repaying') return ['pending', 'Payment sent, proof pending. Do not pay again.']
      const cleared = stage === 'Repaid'
      const checked = await add('Payment proof', 'RepaymentChecked', async (b) => {
        const then = await at(b)
        return then.cleared === v.cleared && Number(then.stage) === Number(v.stage)
      })
      if (checked.args.cleared !== cleared) throw new Error('The published result does not match the invoice.')
      await signed(checked.hash, v.cleared, cleared ? 1 : 0)
      if (!cleared) return ['pending', 'The last payment attempt did not clear. The pledge is still open. Zama KMS signatures match.']
      return ['verified', 'The full payment cleared and the pledge was released. Zama KMS signatures match.']
    })

    return { ...result, ok: steps.every((s) => s.status !== 'unverified') }
  } catch (error) {
    return { ...result, ok: false, error: errorMessage(error) }
  } finally {
    provider.destroy()
  }
}
