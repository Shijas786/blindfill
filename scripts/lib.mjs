// Shared helpers for the BlindFill testnet scripts. Keys come only from the
// environment at runtime and are never written, logged or echoed.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Wallet, formatEther, formatUnits, getAddress, isHexString, parseEther, parseUnits } from 'ethers'
import { CHAIN_ID, RPC_URLS, assertChain, errorMessage, readProvider } from '../web/chain.js'

export const root = fileURLToPath(new URL('..', import.meta.url))
export const evidencePath = root + 'web/evidence.json'

const secrets = new Set()

/** The override from the environment, or the public endpoints in order. */
export function rpcUrl() {
  return process.env.BSC_TESTNET_RPC || RPC_URLS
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

export function artifact(name, file = name) {
  const path = `${root}out/${file}.sol/${name}.json`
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

// ---------------------------------------------------------- public evidence

const units = (v) => {
  if (!/^\d{1,20}$/.test(String(v))) throw new Error('Invalid amount in record')
  return String(v)
}

export function cleanRecord(r) {
  const winner = Number(r.winner)
  const funded = r.outcome === 'funded'
  if (!funded && r.outcome !== 'refused') throw new Error('Invalid outcome in record')
  if (!Number.isInteger(winner) || (funded ? winner < 1 || winner > 3 : winner !== 0)) throw new Error('Invalid winner in record')
  const steps = funded ? ['submit', 'confirm', 'decide', 'close', 'settle', 'repay', 'release'] : ['submit', 'confirm', 'decide']
  const txs = Object.fromEntries(
    steps.map((s) => {
      if (!isHash(r.txs[s])) throw new Error(`Invalid ${s} hash in record`)
      return [s, r.txs[s].toLowerCase()]
    }),
  )
  const { demo } = r
  return {
    flow: String(r.flow),
    chainId: CHAIN_ID,
    contract: getAddress(r.contract),
    invoiceId: String(BigInt(r.invoiceId)),
    supplier: getAddress(r.supplier),
    customer: getAddress(r.customer),
    lenders: r.lenders.map((a) => getAddress(a)),
    outcome: r.outcome,
    winner,
    // The supplier's private view. Published only because these invoices are made up.
    demo: {
      supplierName: String(demo.supplierName),
      number: String(demo.number),
      claimed: units(demo.claimed),
      books: units(demo.books),
      maxFee: units(demo.maxFee),
      ...(funded ? { fee: units(demo.fee), advance: units(demo.advance) } : { reason: Number(demo.reason) }),
    },
    txs,
  }
}

export function cleanDeployment(d) {
  for (const v of [d.runtimeHash, d.txs.blindFill, d.txs.testDesk]) if (!isHash(v)) throw new Error('Invalid hash in deployment')
  return {
    blindFill: getAddress(d.blindFill),
    usd: getAddress(d.usd),
    testDesk: getAddress(d.testDesk),
    testCustomer: getAddress(d.testCustomer),
    testLenders: d.testLenders.map((panel) => panel.map((a) => getAddress(a))),
    deployer: getAddress(d.deployer),
    block: Number(d.block),
    runtimeHash: d.runtimeHash.toLowerCase(),
    compiler: 'solc 0.8.28 (cancun, optimizer 200)',
    txs: { blindFill: d.txs.blindFill, testDesk: d.txs.testDesk },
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
