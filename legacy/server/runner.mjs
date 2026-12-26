// Runs the three demo invoices onchain from one wallet: an honest one, one inflated tenfold and the
// honest one pledged again to other lenders. Used by the demo server and by legacy/demo.mjs.
import { randomInt } from 'node:crypto'
import { gasPrice } from '../../scripts/lib.mjs'
import {
  STAGES,
  UNIT,
  contracts,
  decryptHandles,
  decryptResult,
  encryptConfirmation,
  encryptInvoice,
  errorMessage,
  invoiceFingerprint,
  parseLogs,
} from '../../web/chain.js'

const WINDOW = 900
export const SUPPLIER = 'Brightside Furniture'

export function makeDemoInvoice() {
  const amount = BigInt(randomInt(180, 960)) * 100n * UNIT + BigInt(randomInt(0, 100)) * UNIT
  return { supplierName: SUPPLIER, number: `INV-${randomInt(10_000, 99_999)}`, amount, maxFee: (amount * 26n) / 1000n }
}

/** Sends one transaction at a time from one wallet and waits for it. */
export function makeSender(signer, provider) {
  let nonce = null
  let spent = 0n
  return {
    get spent() {
      return spent
    },
    async send(request) {
      const tx = await request
      const price = await gasPrice(provider)
      const gasLimit = ((await signer.estimateGas(tx)) * 12n) / 10n
      nonce ??= await provider.getTransactionCount(signer.address, 'pending')
      let receipt
      try {
        const sent = await signer.sendTransaction({ ...tx, gasLimit, gasPrice: price, nonce })
        receipt = await provider.waitForTransaction(sent.hash, 1, 120_000)
        if (receipt?.status !== 1) throw new Error(receipt ? `Transaction reverted: ${sent.hash}` : `Not mined in time: ${sent.hash}`)
      } catch (error) {
        nonce = null
        throw error
      }
      nonce++
      spent += receipt.gasUsed * receipt.gasPrice
      return receipt
    },
  }
}

/**
 * `emit({ flow, step, state, tx?, ... })` is called as each step starts and lands. Resolves to one
 * record per invoice in the web/evidence.json shape.
 */
export async function runDemo({ signer, sdk, provider, sender = makeSender(signer, provider), emit = () => {}, base = makeDemoInvoice() }) {
  const { d, fill, desk, testCustomer } = contracts(signer)
  const fingerprint = invoiceFingerprint({ customer: d.testCustomer, ...base })
  const flows = [
    { flow: 'honest', claimed: base.amount, panel: 0, expect: 1 },
    { flow: 'inflated', claimed: base.amount * 10n, panel: 0, expect: 0, reason: 1 },
    { flow: 'repledged', claimed: base.amount, panel: 1, expect: 0, reason: 2 },
  ]
  const records = []

  for (const { flow, claimed, panel, expect, reason: expectedReason } of flows) {
    const lenders = d.testLenders[panel]
    const txs = {}
    const maxFee = (claimed * 26n) / 1000n
    const demo = { supplierName: base.supplierName, number: base.number, claimed: String(claimed), books: String(base.amount), maxFee: String(maxFee) }
    let invoiceId = null
    const step = async (name, work, extra = {}) => {
      emit({ flow, step: name, state: 'start', invoiceId, ...extra })
      const { receipt, ...rest } = await work()
      txs[name] = receipt.hash
      emit({ flow, step: name, state: 'done', invoiceId, tx: receipt.hash, block: receipt.blockNumber, ...rest })
    }
    const publish = (name, handle, method, field) =>
      step(name, async () => {
        const v = await fill.invoice(invoiceId)
        const { value, proof } = await decryptResult(sdk, v[handle], { attempts: 60, delayMs: 2000 })
        const receipt = await sender.send(fill[method].populateTransaction(invoiceId, value, proof))
        const out = { receipt, [field]: value }
        if (name === 'decide' && value === 0) {
          const { reason } = await decryptHandles(sdk, d.blindFill, [['reason', v.reason]])
          demo.reason = Number(reason)
          if (demo.reason !== expectedReason) throw new Error(`Unexpected refusal reason for ${flow}`)
          out.reason = demo.reason
        }
        if (name === 'settle' && value > 0) {
          const after = await fill.invoice(invoiceId)
          const { fee, advance } = await decryptHandles(sdk, d.blindFill, [['fee', after.fee], ['advance', after.advance]])
          Object.assign(demo, { fee: String(fee), advance: String(advance) })
          Object.assign(out, { fee: demo.fee, advance: demo.advance })
        }
        result = value
        return out
      })
    let result

    await step(
      'submit',
      async () => {
        const args = await encryptInvoice(sdk, d.blindFill, signer.address, { fingerprint, amount: claimed, maxFee })
        const receipt = await sender.send(fill.submit.populateTransaction(d.testCustomer, lenders, WINDOW, ...args))
        invoiceId = String(parseLogs(receipt, d.blindFill).find((l) => l.name === 'Submitted').args.id)
        return { receipt, invoiceId }
      },
      { demo: { ...demo } },
    )
    await step('confirm', async () => {
      const args = await encryptConfirmation(sdk, d.testCustomer, signer.address, { fingerprint, amount: base.amount })
      const receipt = await sender.send(testCustomer.confirm.populateTransaction(invoiceId, ...args))
      const { compared } = parseLogs(receipt, d.blindFill).find((l) => l.name === 'Confirmed').args
      return { receipt, compared: Number(compared) }
    })
    await publish('decide', 'check', 'decide', 'accepted')
    if (result !== expect) throw new Error(`${flow} invoice came back ${result ? 'accepted' : 'refused'}`)

    const record = { flow, chainId: 97, contract: d.blindFill, invoiceId, supplier: signer.address, customer: d.testCustomer, lenders, outcome: 'refused', winner: 0, demo, txs }
    if (expect === 1) {
      await step('close', async () => ({ receipt: await sender.send(desk.quoteAndClose.populateTransaction(invoiceId)) }))
      await publish('settle', 'result', 'settle', 'winner')
      if (!result) throw new Error('No lender filled the honest invoice')
      Object.assign(record, { outcome: 'funded', winner: result })
      // Repaid only after the second pledge has been tried, further down.
      record.finish = async () => {
        await step('repay', async () => ({ receipt: await sender.send(testCustomer.repay.populateTransaction(invoiceId)) }))
        await publish('release', 'cleared', 'finishRepayment', 'cleared')
        if (result !== 1) throw new Error('The repayment did not clear')
      }
    }
    records.push(record)
  }

  for (const record of records) {
    const { finish } = record
    delete record.finish
    await finish?.()
  }
  return records
}

/**
 * Finishes this wallet's invoices that an interrupted run left open, so their pledges do not fill the
 * test customer's registry. Looks at the last `depth` invoices only.
 */
export async function sweep({ signer, sdk, provider, sender = makeSender(signer, provider), depth = 40, log = () => {} }) {
  const { fill, desk, testCustomer } = contracts(signer)
  const last = Number(await fill.invoiceCount())
  for (let id = last; id > Math.max(0, last - depth); id--) {
    try {
      for (let guard = 0; guard < 6; guard++) {
        const v = await fill.invoice(id)
        if (v.supplier !== signer.address) break
        const stage = STAGES[Number(v.stage)]
        const publish = async (handle, method) => {
          const { value, proof } = await decryptResult(sdk, v[handle], { attempts: 30, delayMs: 2000 })
          return sender.send(fill[method].populateTransaction(id, value, proof))
        }
        if (stage === 'Checking') await publish('check', 'decide')
        else if (stage === 'Quoting') {
          const now = Number((await provider.getBlock('latest')).timestamp)
          if (now < Number(v.quoteDeadline)) await sender.send(desk.quoteAndClose.populateTransaction(id))
          else await sender.send(fill.close.populateTransaction(id))
        } else if (stage === 'Closed') await publish('result', 'settle')
        else if (stage === 'Funded') await sender.send(testCustomer.repay.populateTransaction(id))
        else if (stage === 'Repaying') await publish('cleared', 'finishRepayment')
        else break
        log(`swept invoice ${id} from ${stage}`)
      }
    } catch (error) {
      log(`could not sweep invoice ${id}: ${errorMessage(error)}`)
    }
  }
}
