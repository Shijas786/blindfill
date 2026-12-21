// Shared helpers for the BlindFill testnet scripts. Keys come only from the
// environment at runtime and are never written, logged or echoed.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Wallet, formatEther, formatUnits, getAddress, isHexString, parseEther, parseUnits } from 'ethers'
import { CHAIN_ID, RPC_URL, assertChain, errorMessage, readProvider } from '../web/chain.js'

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
 * state file already holds its hash; otherwise the gas is estimated, checked
 * against the remaining budget, and only then sent.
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
      const populated = { ...tx, from: signer.address }
      const estimate = await signer.estimateGas(populated)
      const gasLimit = (estimate * 12n) / 10n
      const cost = gasLimit * this.price
      const spent = BigInt(this.state.spentWei)
      if (spent + cost > this.limit) {
        throw new Error(`${label}: quote ${tbnb(cost)} would exceed BLINDFILL_MAX_TBNB (spent ${tbnb(spent)})`)
      }
      log(`${label}: ~${estimate} gas, up to ${tbnb(cost)}`)
      const sent = await signer.sendTransaction({ ...tx, gasLimit, gasPrice: this.price, chainId: CHAIN_ID })
      this.state.tx[label] = sent.hash
      this.state.spentWei = (spent + cost).toString()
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
export const SCENARIO_GAS = { faucet: 150_000n, operator: 60_000n, open: 1_500_000n, bid: 1_800_000n, close: 1_500_000n, settle: 4_000_000n, revoke: 40_000n }

/**
 * Steps scenario.mjs passes to Sender.run, in order and with its exact labels.
 * An operator step is dropped once its open or bid was sent (approval may since
 * be revoked), or when approval already holds and the step was never sent.
 */
export function scenarioSteps(absent = [], tx = {}, approved = {}) {
  const step = (role, kind, label = `${role}:${kind}`, usedBy) => ({ label, role, step: kind, usedBy })
  const slots = [1, 2, 3].filter((s) => !absent.includes(s))
  const all = [
    step('merchant', 'faucet'),
    step('merchant', 'operator', undefined, 'open'),
    ...slots.flatMap((s) => [step(`dealer${s}`, 'faucet'), step(`dealer${s}`, 'operator', undefined, `bid:${s}`)]),
    step('merchant', 'open', 'open'),
    ...slots.map((s) => step(`dealer${s}`, 'bid', `bid:${s}`)),
    step('merchant', 'close', 'close'),
    step('merchant', 'settle', 'settle'),
    step('merchant', 'revoke'),
    ...slots.map((s) => step(`dealer${s}`, 'revoke')),
  ]
  return all.filter((s) => !s.usedBy || !(tx[s.usedBy] || (approved[s.role] && !tx[s.label])))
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

/** Rejects a state file that does not belong to this scenario and deployment. */
export function checkScenarioState(state, { scenario, contract, absent }) {
  const where = `scenario-${scenario}.local.json`
  if (state.scenario !== scenario || state.contract !== contract) throw new Error(`${where} belongs to another deployment; remove it to start over`)
  const tx = state.tx ?? {}
  if (typeof tx !== 'object' || Array.isArray(tx)) throw new Error(`${where} holds invalid transactions`)
  const known = new Set(scenarioSteps(absent).map((s) => s.label))
  for (const [k, v] of Object.entries(tx)) {
    if (!known.has(k) && !SPONSOR.test(k)) throw new Error(`${where} holds unknown step ${k}`)
    if (!isHash(v)) throw new Error(`${where} holds an invalid hash for ${k}`)
  }
  if (state.spentWei !== undefined && !/^\d+$/.test(String(state.spentWei))) throw new Error(`${where} holds invalid spentWei`)
  if (!state.hidden && Object.keys(tx).some((k) => k === 'open' || k.startsWith('bid:'))) {
    throw new Error(`${where} predates hidden terms; remove it to start over`)
  }
  if (tx.open && !Number.isSafeInteger(state.bidDeadline)) throw new Error(`${where} lacks the bid deadline`)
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
