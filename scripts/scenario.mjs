// Runs one live BlindFill order on BSC testnet with existing, dedicated test accounts.
//   node scripts/scenario.mjs fill    -> three dealers bid, slots 2 and 3 tie, slot 2 wins
//   node scripts/scenario.mjs nofill  -> two dealers bid above the cap, dealer 3 never shows
// Dry run by default (prints a quote). BLINDFILL_CONFIRM=yes sends. Rerun to resume.
import { randomInt } from 'node:crypto'
import { Contract, getAddress, parseEther } from 'ethers'
import { node } from '@zama-fhe/sdk/node'
import {
  BLINDFILL_ABI,
  TOKEN_ABI,
  LOT_EUR_CENTS,
  STAGES,
  decryptWinner,
  encryptAmount,
  makeClient,
  verifyEvidence,
} from '../web/chain.js'
import {
  Sender,
  applyQuote,
  budgetLimit,
  cleanRecord,
  confirmed,
  connect,
  ensureOperator,
  fail,
  gasPrice,
  loadEvidence,
  log,
  missedBidError,
  missedBids,
  quoteScenario,
  readJson,
  root,
  rpcUrl,
  signerFromEnv,
  sponsorEnabled,
  sponsorLabel,
  upsertRecord,
  writeJson,
} from './lib.mjs'

const SCENARIOS = {
  // fill: all three ask within the cap, slots 2 and 3 tie at the lowest ask, slot 2 wins.
  fill: { window: 900, winner: 2, absent: [] },
  // nofill: slots 1 and 2 ask above the cap, slot 3 never bids.
  nofill: { window: 300, winner: 0, absent: [3] },
}
// Same public faucet amount for every order so the mint never hints at the hidden cap.
const MERCHANT_FAUCET_CENTS = 50_000n

const name = process.argv[2]
const plan = SCENARIOS[name]
const statePath = `${root}scenario-${name}.local.json`
const sdks = []

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Hidden cap and asks in USD cents, drawn once per order. Never logged or exported. */
function drawTerms() {
  if (name === 'fill') {
    const maxPrice = randomInt(10_600, 11_200)
    const tie = randomInt(10_400, maxPrice)
    return { maxPrice, asks: [randomInt(tie + 1, maxPrice + 1), tie, tie] }
  }
  const maxPrice = randomInt(10_300, 10_800)
  return { maxPrice, asks: [randomInt(maxPrice + 1, maxPrice + 500), randomInt(maxPrice + 1, maxPrice + 500), null] }
}

function loadTerms(hidden) {
  const cents = (v) => Number.isSafeInteger(v) && v > 0 && BigInt(v) <= MERCHANT_FAUCET_CENTS
  const asks = hidden?.asks
  let ok =
    cents(hidden?.maxPrice) &&
    Array.isArray(asks) &&
    asks.length === 3 &&
    asks.every((a, i) => (plan.absent.includes(i + 1) ? a === null : cents(a)))
  if (ok && name === 'fill') ok = asks[1] === asks[2] && asks[1] <= hidden.maxPrice && asks[0] > asks[1]
  if (ok && name === 'nofill') ok = asks[0] > hidden.maxPrice && asks[1] > hidden.maxPrice
  if (!ok) throw new Error(`${statePath} holds invalid hidden terms; remove it to start over`)
  return {
    maxPrice: BigInt(hidden.maxPrice),
    asks: asks.map((a) => (a === null ? null : BigInt(a))),
    price: plan.winner ? BigInt(asks[plan.winner - 1]) : null,
  }
}

async function main() {
  if (!plan) throw new Error('Usage: node scripts/scenario.mjs fill|nofill')
  const provider = await connect()
  const deployment = loadEvidence().deployment
  if (!deployment) throw new Error('Deploy first (npm run deploy)')

  const merchant = signerFromEnv('BLINDFILL_MERCHANT_KEY', provider)
  const dealers = [1, 2, 3].map((i) => signerFromEnv(`BLINDFILL_DEALER${i}_KEY`, provider))
  const sponsor = sponsorEnabled() ? signerFromEnv('BLINDFILL_DEPLOYER_KEY', provider) : null
  const roles = [merchant, ...dealers]
  if (new Set(roles.map((r) => r.address)).size !== 4) throw new Error('Merchant and dealers must be four distinct accounts')
  if (sponsor && roles.some((r) => r.address === sponsor.address)) throw new Error('Sponsor must not be a scenario role')

  const fill = new Contract(deployment.blindFill, BLINDFILL_ABI, provider)
  const eur = new Contract(deployment.eur, TOKEN_ABI, provider)
  const usd = new Contract(deployment.usd, TOKEN_ABI, provider)
  const price = await gasPrice(provider)
  const limit = budgetLimit()

  // ---- validate saved progress and quote what is left (nothing is written before confirmation)
  const state = readJson(statePath, { scenario: name, contract: deployment.blindFill })
  const tokenOf = (role) => (role === 'merchant' ? usd : eur)
  const signerOf = (role) => (role === 'merchant' ? merchant : dealers[Number(role.slice('dealer'.length)) - 1])
  const isOperator = (role) => tokenOf(role).isOperator(signerOf(role).address, deployment.blindFill)
  log(`Scenario ${name}: BlindFill ${deployment.blindFill}, gas price ${price} wei`)
  const quote = await quoteScenario({
    provider,
    state,
    scenario: name,
    contract: deployment.blindFill,
    absent: plan.absent,
    merchant: merchant.address,
    dealers: dealers.map((d) => d.address),
    isOperator,
    price,
    limit,
    sponsor,
  })
  if (state.hidden) loadTerms(state.hidden)
  if (!confirmed()) {
    log('Dry run only. Set BLINDFILL_CONFIRM=yes to send.')
    return
  }

  // ---- execute (resumable)
  const save = () => writeJson(statePath, state, { mode: 0o600 })
  state.tx ??= {}
  applyQuote(state, quote)
  if (!state.hidden) state.hidden = drawTerms()
  save()
  const terms = loadTerms(state.hidden)
  const sender = new Sender({ provider, state, save, price, limit })
  const bidders = dealers.filter((_, i) => !plan.absent.includes(i + 1))

  for (const label of Object.keys(state.tx).filter((k) => k.startsWith('sponsor:'))) {
    await sender.run(label, sponsor, () => {
      throw new Error(`${label}: unexpected resend`)
    })
  }
  for (const t of quote.topUps) {
    await sender.run(sponsorLabel(t.to), sponsor, async () => ({ to: t.to, value: t.value }))
  }
  const approve = (role) =>
    ensureOperator({
      sender,
      role,
      signer: signerOf(role),
      isOperator: () => isOperator(role),
      request: () => tokenOf(role).setOperator.populateTransaction(deployment.blindFill, Math.floor(Date.now() / 1000) + 86_400),
    })
  await sender.run('merchant:faucet', merchant, () => usd.faucet.populateTransaction(MERCHANT_FAUCET_CENTS))
  await approve('merchant')
  for (const d of bidders) {
    const tag = `dealer${dealers.indexOf(d) + 1}`
    await sender.run(`${tag}:faucet`, d, () => eur.faucet.populateTransaction(LOT_EUR_CENTS))
    await approve(tag)
  }
  const merchantSdk = makeClient(merchant, node())
  sdks.push(merchantSdk)
  // Approval may have expired since it was set or awaited: recheck right before the pull.
  await approve('merchant')
  if (!state.tx.open) {
    const head = await provider.getBlock('latest')
    state.bidDeadline = Number(head.timestamp) + plan.window
    save()
  }
  const openReceipt = await sender.run('open', merchant, async () => {
    const [handle, proof] = await encryptAmount(merchantSdk, deployment.blindFill, merchant.address, terms.maxPrice)
    return fill.open.populateTransaction(roles.slice(1).map((r) => r.address), state.bidDeadline, handle, proof)
  })
  const opened = openReceipt.logs
    .filter((l) => l.address === deployment.blindFill)
    .map((l) => fill.interface.parseLog(l))
    .find((l) => l?.name === 'Opened')
  state.orderId = opened.args.id.toString()
  state.openedAt = (await provider.getBlock(openReceipt.blockNumber)).timestamp
  save()
  const id = BigInt(state.orderId)
  log('Order', state.orderId)

  const bidWindow = async (slot) => {
    const head = await provider.getBlock('latest')
    const missed = missedBids(plan.absent, state.tx, state.bidDeadline, Number(head.timestamp))
    if (missed.includes(slot)) throw missedBidError(name, missed, state)
  }
  for (const [i, d] of dealers.entries()) {
    if (terms.asks[i] === null) continue
    const slot = i + 1
    if (!state.tx[`bid:${slot}`]) {
      await bidWindow(slot)
      await approve(`dealer${slot}`)
      await bidWindow(slot)
    }
    const sdk = makeClient(d, node())
    sdks.push(sdk)
    await sender.run(`bid:${slot}`, d, async () => {
      const [handle, proof] = await encryptAmount(sdk, deployment.blindFill, d.address, terms.asks[i])
      return fill.bid.populateTransaction(id, handle, proof)
    })
  }

  if (!state.tx.close && bidders.length < 3) {
    for (;;) {
      const head = await provider.getBlock('latest')
      if (head.timestamp >= state.bidDeadline) break
      log(`Waiting ${state.bidDeadline - head.timestamp}s for the bid deadline (absent dealer)`)
      await sleep(Math.min(15, state.bidDeadline - head.timestamp + 2) * 1000)
    }
  }
  const closeReceipt = await sender.run('close', merchant, () => fill.close.populateTransaction(id))

  const settleReceipt = await sender.run('settle', merchant, async () => {
    const { result } = await fill.order(id)
    const { winner, proof } = await decryptWinner(merchantSdk, result, { onStatus: (m) => log(m) })
    if (winner !== plan.winner) throw new Error(`Unexpected winner slot ${winner}`)
    return fill.settle.populateTransaction(id, winner, proof)
  })
  const after = await fill.order(id)
  if (STAGES[Number(after.stage)] !== (plan.winner ? 'Filled' : 'NoFill')) throw new Error('Unexpected final stage')

  // Private receipt sanity check by the merchant (values are not printed).
  const clear = await merchantSdk.decryption.decryptValues(
    [after.change, ...(plan.winner ? [after.price] : [])].map((h) => ({ encryptedValue: h, contractAddress: deployment.blindFill })),
  )
  const change = BigInt(clear[after.change])
  const expectChange = plan.winner ? terms.maxPrice - terms.price : terms.maxPrice
  if (change !== expectChange || (plan.winner && BigInt(clear[after.price]) !== terms.price)) {
    throw new Error('Merchant private receipt does not match the scenario')
  }
  log('Merchant private receipt matches the scenario')

  for (const [label, who, token] of [['merchant', merchant, usd], ...bidders.map((d) => [`dealer${dealers.indexOf(d) + 1}`, d, eur])]) {
    await sender.run(`${label}:revoke`, who, () => token.setOperator.populateTransaction(deployment.blindFill, 0))
  }

  const settledBlock = await provider.getBlock(settleReceipt.blockNumber)
  const record = {
    scenario: name,
    contract: deployment.blindFill,
    orderId: state.orderId,
    merchant: merchant.address,
    dealers: dealers.map((d) => d.address),
    winner: plan.winner,
    absentSlots: plan.absent,
    openedAt: state.openedAt,
    bidDeadline: state.bidDeadline,
    settledAt: settledBlock.timestamp,
    settledBlock: settleReceipt.blockNumber,
    txs: {
      open: openReceipt.hash,
      bids: [1, 2, 3].filter((s) => !plan.absent.includes(s)).map((slot) => ({ slot, tx: state.tx[`bid:${slot}`] })),
      close: closeReceipt.hash,
      settle: settleReceipt.hash,
    },
  }
  const result = await verifyEvidence(cleanRecord(record), { rpc: rpcUrl() })
  for (const c of result.checks) log(`  ${c.ok ? 'ok ' : 'FAIL'} ${c.label}`)
  if (!result.ok) throw new Error('Independent verification failed: ' + result.error)
  upsertRecord(record)
  state.done = true
  save()
  log(`Scenario ${name} verified and exported to web/evidence.json`)
}

main()
  .catch(fail)
  .finally(() => {
    for (const s of sdks) {
      try {
        s.dispose()
      } catch {}
    }
    // The Node relayer can keep worker threads alive after disposal.
    setTimeout(() => process.exit(process.exitCode ?? 0), 100)
  })
