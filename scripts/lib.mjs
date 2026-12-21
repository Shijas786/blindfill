// Shared helpers for the BlindFill testnet scripts. Keys come only from the
// environment at runtime and are never written, logged or echoed.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Interface, Wallet, formatEther, formatUnits, getAddress, isHexString, parseEther, parseUnits } from 'ethers'
import { BLINDFILL_ABI, CHAIN_ID, RPC_URL, assertChain, errorMessage, readProvider } from '../web/chain.js'

export const root = fileURLToPath(new URL('..', import.meta.url))
export const evidencePath = root + 'web/evidence.json'

const secrets = new Set()

export function rpcUrl() {
  return process.env.BSC_TESTNET_RPC || RPC_URL
}

export async function connect() {
  const p = readProvider(rpcUrl())
  p.pollingInterval = 1000
  try {
    await assertChain(p)
  } catch (error) {
    p.destroy()
    throw error
  }
  return p
}

export function signerFromEnv(name, provider, { optional = false } = {}) {
  const raw = process.env[name]?.trim()
  if (!raw) {
    if (optional) return null
    throw new Error(`${name} is not set`)
  }
  const key = raw.startsWith('0x') ? raw : '0x' + raw
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error(`${name} is not a 32-byte hex key`)
  secrets.add(key.slice(2).toLowerCase())
  return new Wallet(key, provider)
}

export function redact(text) {
  let out = String(text)
  for (const s of secrets) out = out.replace(new RegExp(s, 'gi'), '[redacted]')
  return out
}

export function log(...parts) {
  console.log(redact(parts.join(' ')))
}

/** Prints a short sanitized reason. Never prints the error object. */
export function fail(error) {
  console.error('Failed: ' + redact(errorMessage(error)))
  process.exitCode = 1
}

export const confirmed = () => process.env.BLINDFILL_CONFIRM === 'yes'
export const sponsorEnabled = () => process.env.BLINDFILL_SPONSOR === 'yes'

export function budgetLimit() {
  return parseEther(process.env.BLINDFILL_MAX_TBNB || '0.05')
}

export async function gasPrice(provider) {
  const floor = parseUnits('0.1', 'gwei')
  const ceiling = parseUnits(process.env.BLINDFILL_MAX_GWEI || '5', 'gwei')
  const fee = await provider.getFeeData()
  const price = fee.gasPrice && fee.gasPrice > floor ? fee.gasPrice : floor
  if (price > ceiling) throw new Error(`Gas price ${formatUnits(price, 'gwei')} gwei exceeds BLINDFILL_MAX_GWEI`)
  return price
}

export const tbnb = (wei) => formatEther(wei) + ' tBNB'

export function artifact(name) {
  const path = `${root}out/${name}.sol/${name}.json`
  if (!existsSync(path)) throw new Error('Contracts are not built. Run npm run build first.')
  return JSON.parse(readFileSync(path, 'utf8'))
}

/**
 * True when on-chain runtime code equals the local build, with immutable slots
 * allowed to hold only the given 32-byte words (each used by exactly one slot group).
 */
export function matchesBuild(art, onchain, allowedWords) {
  const code = onchain.toLowerCase()
  let expected = art.deployedBytecode.object.toLowerCase()
  if (code.length !== expected.length) return false
  const seen = new Set()
  for (const places of Object.values(art.deployedBytecode.immutableReferences ?? {})) {
    const words = new Set(places.map(({ start, length }) => code.slice(2 + start * 2, 2 + (start + length) * 2)))
    if (words.size !== 1) return false
    const [word] = words
    if (!allowedWords.map((w) => w.slice(2).toLowerCase()).includes(word) || seen.has(word)) return false
    seen.add(word)
    for (const { start, length } of places) {
      const at = 2 + start * 2
      expected = expected.slice(0, at) + word + expected.slice(at + length * 2)
    }
  }
  return seen.size === allowedWords.length && code === expected
}

export function readJson(path, fallback) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : structuredClone(fallback)
}

export function writeJson(path, value, { mode } = {}) {
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', mode ? { mode } : undefined)
}

/**
 * Sends one transaction with resume support. The step is skipped when the
 * state file already holds its hash; otherwise the gas is estimated and the
 * full cost (gas limit times price plus any transferred value) is checked
 * against the remaining budget, and only then sent. The cost is added to
 * spentWei and recorded under spentBy[label] in the same save as the hash, so
 * each send is counted exactly once.
 */
export class Sender {
  constructor({ provider, state, save, price, limit }) {
    Object.assign(this, { provider, state, save, price, limit })
    this.state.tx ??= {}
    this.state.spentWei = BigInt(this.state.spentWei ?? 0).toString()
  }

  async run(label, signer, request) {
    if (!this.state.tx[label]) {
      const tx = await request()
      const value = BigInt(tx.value ?? 0)
      if (value < 0n) throw new Error(`${label}: negative value`)
      const populated = { ...tx, from: signer.address }
      const estimate = await signer.estimateGas(populated)
      const gasLimit = (estimate * 12n) / 10n
      const cost = gasLimit * this.price + value
      const spent = BigInt(this.state.spentWei)
      if (spent + cost > this.limit) {
        throw new Error(`${label}: quote ${tbnb(cost)} would exceed BLINDFILL_MAX_TBNB (spent ${tbnb(spent)})`)
      }
      log(`${label}: ~${estimate} gas, up to ${tbnb(cost)}${value ? ` including ${tbnb(value)} sent` : ''}`)
      const sent = await signer.sendTransaction({ ...tx, gasLimit, gasPrice: this.price, chainId: CHAIN_ID })
      this.state.tx[label] = sent.hash
      this.state.spentWei = (spent + cost).toString()
      this.state.spentBy = { ...this.state.spentBy, [label]: cost.toString() }
      this.save()
    }
    const hash = this.state.tx[label]
    const receipt = await this.provider.waitForTransaction(hash, 1, 180_000)
    if (!receipt) throw new Error(`${label}: not mined yet, rerun to resume (${hash})`)
    if (receipt.status !== 1) throw new Error(`${label}: reverted (${hash})`)
    log(`${label}: ${hash}`)
    return receipt
  }
}

const isHash = (v) => isHexString(v, 32)

// ---------------------------------------------------------- scenario plan

/** Rough per-step gas used only for the up-front quote; every send is re-estimated. */
export const SCENARIO_GAS = { faucet: 150_000n, operator: 60_000n, open: 1_500_000n, bid: 1_800_000n, close: 1_500_000n, settle: 4_000_000n, revoke: 40_000n, topup: 30_000n }

/** Seconds before the bid deadline after which a bid is no longer attempted (it could be mined late and revert). */
export const BID_MARGIN = 10

const stateFile = (scenario) => `scenario-${scenario}.local.json`

/** The order step that pulls funds from a role through its operator approval. */
export const pullOf = (role) => (role === 'merchant' ? 'open' : `bid:${role.slice('dealer'.length)}`)

/** Role that signs a scenario step, or null for sponsor top-ups. */
export function roleOf(label) {
  if (label === 'open' || label === 'close' || label === 'settle') return 'merchant'
  const bid = /^bid:([123])$/.exec(label)
  if (bid) return `dealer${bid[1]}`
  return /^(merchant|dealer[123]):/.exec(label)?.[1] ?? null
}

const OPERATOR = /^(merchant|dealer[123]):operator(?::(\d+))?$/

/** Saved operator approvals for a role in send order: `role:operator`, then renewals `role:operator:2`, `:3`, ... */
export function operatorLabels(tx, role) {
  return Object.keys(tx)
    .map((k) => [k, OPERATOR.exec(k)])
    .filter(([, m]) => m?.[1] === role)
    .map(([k, m]) => [k, m[2] ? Number(m[2]) : 1])
    .sort((a, b) => a[1] - b[1])
    .map(([k]) => k)
}

/** A label no earlier approval used, so a renewal resumes on its own. */
export function nextOperatorLabel(tx, role) {
  const n = operatorLabels(tx, role).length
  return n ? `${role}:operator:${n + 1}` : `${role}:operator`
}

/**
 * Steps scenario.mjs passes to Sender.run, in order and with its exact labels.
 * Operator steps exist only while the role's pull (open or bid) is unsent:
 * saved approvals are awaited, and a new one is planned unless approval holds now.
 */
export function scenarioSteps(absent = [], tx = {}, approved = {}) {
  const step = (role, kind, label = `${role}:${kind}`) => ({ label, role, step: kind })
  const slots = [1, 2, 3].filter((s) => !absent.includes(s))
  const operator = (role) => {
    if (tx[pullOf(role)]) return []
    const saved = operatorLabels(tx, role).map((l) => step(role, 'operator', l))
    return approved[role] ? saved : [...saved, step(role, 'operator', nextOperatorLabel(tx, role))]
  }
  return [
    step('merchant', 'faucet'),
    ...operator('merchant'),
    ...slots.flatMap((s) => [step(`dealer${s}`, 'faucet'), ...operator(`dealer${s}`)]),
    step('merchant', 'open', 'open'),
    ...slots.map((s) => step(`dealer${s}`, 'bid', `bid:${s}`)),
    step('merchant', 'close', 'close'),
    step('merchant', 'settle', 'settle'),
    step('merchant', 'revoke'),
    ...slots.map((s) => step(`dealer${s}`, 'revoke')),
  ]
}

/** Gas wei per role for the steps not yet sent. */
export function remainingNeeds(absent, tx, approved, price) {
  const needs = {}
  for (const s of scenarioSteps(absent, tx, approved)) {
    if (!tx[s.label]) needs[s.role] = (needs[s.role] ?? 0n) + SCENARIO_GAS[s.step] * price
  }
  return needs
}

export const sponsorLabel = (to) => `sponsor:${getAddress(to)}`
const SPONSOR = /^sponsor:(?:\d+:)?(0x[0-9a-fA-F]{40})$/

/** True when the state already records a top-up to `to` (current or older label form). */
export function sponsored(tx, to) {
  return Object.keys(tx).some((k) => SPONSOR.exec(k)?.[1].toLowerCase() === to.toLowerCase())
}

function knownLabel(label, base) {
  if (base.has(label) || SPONSOR.test(label)) return true
  const m = OPERATOR.exec(label)
  return Boolean(m && base.has(`${m[1]}:operator`))
}

const isAddress = (v) => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v)
const blindFill = new Interface(BLINDFILL_ABI)

/** Rejects a state file that does not belong to this scenario and deployment. */
export function checkScenarioState(state, { scenario, contract, absent }) {
  const where = stateFile(scenario)
  if (state.scenario !== scenario || state.contract !== contract) throw new Error(`${where} belongs to another deployment; remove it to start over`)
  const tx = state.tx ?? {}
  if (typeof tx !== 'object' || Array.isArray(tx)) throw new Error(`${where} holds invalid transactions`)
  const base = new Set(scenarioSteps(absent).map((s) => s.label))
  for (const [k, v] of Object.entries(tx)) {
    if (!knownLabel(k, base)) throw new Error(`${where} holds unknown step ${k}`)
    if (!isHash(v)) throw new Error(`${where} holds an invalid hash for ${k}`)
    const [, role, n] = OPERATOR.exec(k) ?? []
    if (n !== undefined) {
      const before = Number(n) === 2 ? `${role}:operator` : `${role}:operator:${Number(n) - 1}`
      if (!/^[1-9]\d*$/.test(n) || Number(n) < 2 || !tx[before]) throw new Error(`${where} holds an out-of-order approval ${k}`)
    }
  }
  if (state.spentWei !== undefined && !/^\d+$/.test(String(state.spentWei))) throw new Error(`${where} holds invalid spentWei`)
  if (state.spentBy !== undefined) {
    if (typeof state.spentBy !== 'object' || state.spentBy === null || Array.isArray(state.spentBy)) throw new Error(`${where} holds invalid spentBy`)
    for (const [k, v] of Object.entries(state.spentBy)) {
      if (!tx[k] || !/^\d+$/.test(String(v))) throw new Error(`${where} holds invalid spentBy for ${k}`)
    }
  }
  if (state.merchant !== undefined || state.dealers !== undefined) {
    const ok = isAddress(state.merchant) && Array.isArray(state.dealers) && state.dealers.length === 3 && state.dealers.every(isAddress)
    if (!ok) throw new Error(`${where} holds invalid wallet addresses`)
  }
  if (!state.hidden && Object.keys(tx).some((k) => k === 'open' || k.startsWith('bid:'))) {
    throw new Error(`${where} predates hidden terms; remove it to start over`)
  }
  if (tx.open && !Number.isSafeInteger(state.bidDeadline)) throw new Error(`${where} lacks the bid deadline`)
}

/**
 * Returns the merchant and ordered dealer addresses to persist, or throws when
 * they differ from the ones the state was saved with. Older state files hold no
 * addresses, so every saved transaction must instead be shown, through the RPC,
 * to come from (or top up) the current wallets. A saved open transaction must
 * also target the state's contract and list the current dealers in slot order,
 * which covers a slot that never sent anything (an absent dealer). Missing data
 * fails closed.
 */
export async function checkWallets(provider, state, { scenario, merchant, dealers }) {
  const where = stateFile(scenario)
  const want = { merchant: getAddress(merchant), dealers: dealers.map((a) => getAddress(a)) }
  const changed = `${where} was saved with other merchant or dealer wallets (in this slot order); restore the original keys or remove the file to start over. Nothing was sent.`
  if (state.merchant !== undefined || state.dealers !== undefined) {
    const same = getAddress(state.merchant) === want.merchant && state.dealers.every((a, i) => getAddress(a) === want.dealers[i])
    if (!same) throw new Error(changed)
    return want
  }
  const byRole = { merchant: want.merchant, dealer1: want.dealers[0], dealer2: want.dealers[1], dealer3: want.dealers[2] }
  const all = Object.values(byRole).map((a) => a.toLowerCase())
  for (const [label, hash] of Object.entries(state.tx ?? {})) {
    const to = SPONSOR.exec(label)?.[1]
    if (to) {
      if (!all.includes(to.toLowerCase())) throw new Error(changed)
      continue
    }
    const sent = await provider.getTransaction(hash)
    if (!sent || !isAddress(sent.from)) {
      throw new Error(`${where} has no wallet addresses and the RPC did not return ${label} (${hash}) to check them; nothing was sent, rerun later`)
    }
    if (getAddress(sent.from) !== byRole[roleOf(label)]) throw new Error(changed)
    if (label === 'open') {
      if (!isAddress(sent.to) || typeof sent.data !== 'string') {
        throw new Error(`${where} has no wallet addresses and the RPC did not return the destination and input of open (${hash}) to check them; nothing was sent, rerun later`)
      }
      if (getAddress(sent.to) !== getAddress(state.contract)) throw new Error(changed)
      let listed
      try {
        const call = blindFill.parseTransaction({ data: sent.data })
        listed = call?.name === 'open' ? call.args.dealers.map((a) => getAddress(a)) : null
      } catch {
        listed = null
      }
      if (!listed || listed.length !== 3 || listed.some((a, i) => a !== want.dealers[i])) throw new Error(changed)
    }
  }
  return want
}

/**
 * Sponsor top-ups saved by older versions counted only their gas. Returns the
 * principal of each such top-up, read through provider.getTransaction, so it
 * can be added to spentWei. Missing or mismatched data fails closed.
 */
export async function legacySponsorSpend(provider, state) {
  const out = []
  for (const [label, hash] of Object.entries(state.tx ?? {})) {
    const to = SPONSOR.exec(label)?.[1]
    if (!to || state.spentBy?.[label] !== undefined) continue
    const sent = await provider.getTransaction(hash)
    if (!sent || typeof sent.value !== 'bigint' || sent.value < 0n || !isAddress(sent.to)) {
      throw new Error(`${label}: the RPC did not return ${hash} with its value, so the sponsor top-up cannot be counted against BLINDFILL_MAX_TBNB; nothing was sent, rerun later`)
    }
    if (sent.to.toLowerCase() !== to.toLowerCase()) throw new Error(`${label}: ${hash} does not pay ${to}; nothing was sent`)
    out.push({ label, value: sent.value })
  }
  return out
}

/** Unsent bids that can no longer be placed safely before the deadline. */
export function missedBids(absent, tx, bidDeadline, now) {
  if (!tx.open || now + BID_MARGIN < bidDeadline) return []
  return [1, 2, 3].filter((s) => !absent.includes(s) && !tx[`bid:${s}`])
}

export function missedBidError(scenario, slots, state) {
  const order = state.orderId ? `order ${state.orderId}` : `the order opened in ${state.tx.open}`
  return new Error(
    `Bid window of ${order} has closed (deadline ${state.bidDeadline}) before ${slots.map((s) => `bid:${s}`).join(', ')} was sent; no bid was attempted. ` +
      `The planned outcome is no longer reachable. To recover the escrow, close and settle the order from the web app (or expire it after the settle grace period), ` +
      `revoke the operator approvals, then remove ${stateFile(scenario)} and rerun to open a new order.`,
  )
}

/**
 * Validates saved progress and quotes what is left. It only reads: the state
 * is not changed and nothing is written, so a dry run stays side-effect free.
 * The quote covers role gas, sponsor top-up principal and top-up gas, plus
 * already spent tBNB including the principal of older sponsor top-ups.
 */
export async function quoteScenario({ provider, state, scenario, contract, absent, merchant, dealers, isOperator, price, limit, sponsor = null, out = log }) {
  checkScenarioState(state, { scenario, contract, absent })
  const tx = state.tx ?? {}
  const wallets = await checkWallets(provider, state, { scenario, merchant, dealers })
  if (tx.open) {
    const head = await provider.getBlock('latest')
    const missed = missedBids(absent, tx, state.bidDeadline, Number(head.timestamp))
    if (missed.length) throw missedBidError(scenario, missed, state)
  }
  const legacy = await legacySponsorSpend(provider, state)
  const spent = BigInt(state.spentWei ?? 0) + legacy.reduce((a, l) => a + l.value, 0n)

  const approved = {}
  for (const role of ['merchant', ...[1, 2, 3].filter((s) => !absent.includes(s)).map((s) => `dealer${s}`)]) {
    approved[role] = tx[pullOf(role)] ? true : Boolean(await isOperator(role))
  }
  const needs = remainingNeeds(absent, tx, approved, price)
  let total = 0n
  const topUps = []
  for (const [i, address] of [merchant, ...dealers].entries()) {
    const role = i ? `dealer${i}` : 'merchant'
    const gas = needs[role] ?? 0n
    const need = (gas * 15n) / 10n
    const have = await provider.getBalance(address)
    total += gas
    out(`  ${role} ${address}: needs ~${tbnb(need)}, has ${tbnb(have)}`)
    if (need > have && !sponsored(tx, address)) topUps.push({ to: getAddress(address), value: need - have })
  }
  const topUpTotal = topUps.reduce((a, t) => a + t.value, 0n)
  const topUpGas = BigInt(topUps.length) * SCENARIO_GAS.topup * price
  const quote = total + topUpGas + topUpTotal
  out(
    `Quote: about ${tbnb(total + topUpGas)} in gas` +
      (topUps.length ? `, plus ${tbnb(topUpTotal)} of sponsor top-ups` : '') +
      (spent ? ` (${tbnb(spent)} already spent)` : ''),
  )
  if (spent + quote > limit) throw new Error('Quote exceeds BLINDFILL_MAX_TBNB')
  if (topUps.length && !sponsor) throw new Error('Some roles lack tBNB: fund them or set BLINDFILL_SPONSOR=yes with BLINDFILL_DEPLOYER_KEY')
  return { approved, needs, topUps, total, topUpGas, topUpTotal, spent, legacy, wallets, steps: scenarioSteps(absent, tx, approved) }
}

/** Applies a confirmed quote to the state before anything is sent: wallets, and older sponsor principal counted once. */
export function applyQuote(state, quote) {
  state.merchant = quote.wallets.merchant
  state.dealers = quote.wallets.dealers
  for (const { label, value } of quote.legacy) {
    if (state.spentBy?.[label] !== undefined) continue
    state.spentWei = (BigInt(state.spentWei ?? 0) + value).toString()
    state.spentBy = { ...state.spentBy, [label]: value.toString() }
  }
}

/**
 * Makes sure the role's operator approval holds right before its pull. Saved
 * approvals are awaited first; if approval is still missing (never set, or
 * expired), a renewal is sent under a new label. Does nothing once the pull was sent.
 */
export async function ensureOperator({ sender, role, signer, isOperator, request }) {
  const tx = sender.state.tx
  if (tx[pullOf(role)]) return false
  for (const label of operatorLabels(tx, role)) {
    await sender.run(label, signer, () => {
      throw new Error(`${label}: unexpected resend`)
    })
  }
  if (await isOperator()) return false
  const label = nextOperatorLabel(tx, role)
  await sender.run(label, signer, request)
  if (!(await isOperator())) throw new Error(`${label}: operator approval still missing after confirmation`)
  return true
}

// ---------------------------------------------------------- public evidence

export function cleanRecord(r) {
  const hash = (v) => {
    if (!isHash(v)) throw new Error('Invalid transaction hash in record')
    return v.toLowerCase()
  }
  const winner = Number(r.winner)
  if (!Number.isInteger(winner) || winner < 0 || winner > 3) throw new Error('Invalid winner in record')
  return {
    scenario: String(r.scenario),
    chainId: CHAIN_ID,
    contract: getAddress(r.contract),
    orderId: String(BigInt(r.orderId)),
    merchant: getAddress(r.merchant),
    dealers: r.dealers.map((a) => getAddress(a)),
    winner,
    winningDealer: winner ? getAddress(r.dealers[winner - 1]) : null,
    outcome: winner ? 'filled' : 'no-fill',
    absentSlots: (r.absentSlots ?? []).map(Number),
    openedAt: Number(r.openedAt),
    bidDeadline: Number(r.bidDeadline),
    settledAt: Number(r.settledAt),
    settledBlock: Number(r.settledBlock),
    txs: {
      open: hash(r.txs.open),
      bids: r.txs.bids.map((b) => ({ slot: Number(b.slot), tx: hash(b.tx) })),
      close: hash(r.txs.close),
      settle: hash(r.txs.settle),
    },
  }
}

export function cleanDeployment(d) {
  for (const v of [d.runtimeHash, d.txs.eur, d.txs.usd, d.txs.blindFill]) {
    if (!isHash(v)) throw new Error('Invalid hash in deployment')
  }
  return {
    blindFill: getAddress(d.blindFill),
    eur: getAddress(d.eur),
    usd: getAddress(d.usd),
    deployer: getAddress(d.deployer),
    block: Number(d.block),
    runtimeHash: d.runtimeHash.toLowerCase(),
    compiler: 'solc 0.8.28 (cancun, optimizer 200)',
    txs: { eur: d.txs.eur, usd: d.txs.usd, blindFill: d.txs.blindFill },
  }
}

export function loadEvidence() {
  return readJson(evidencePath, { chainId: CHAIN_ID, deployment: null, records: [] })
}

/** Writes web/evidence.json with whitelisted public fields only. */
export function saveEvidence({ deployment, records }) {
  const out = {
    chainId: CHAIN_ID,
    deployment: deployment ? cleanDeployment(deployment) : null,
    records: (records ?? []).map(cleanRecord),
  }
  writeJson(evidencePath, out)
  return out
}

export function upsertRecord(record) {
  const ev = loadEvidence()
  if (!ev.deployment) throw new Error('No deployment published')
  const clean = cleanRecord(record)
  const records = ev.records.filter((r) => !(r.contract === clean.contract && r.orderId === clean.orderId))
  records.push(clean)
  records.sort((a, b) => a.settledBlock - b.settledBlock)
  return saveEvidence({ deployment: ev.deployment, records })
}
