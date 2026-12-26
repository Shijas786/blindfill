// Opens the published funded invoice to an auditor wallet and checks what that wallet can and cannot read.
// Dry run by default. BLINDFILL_CONFIRM=yes sends.
import { node } from '@zama-fhe/sdk/node'
import { Contract } from 'ethers'
import { contracts, decryptHandles, makeClient } from '../web/chain.js'
import { makeSender } from './server/runner.mjs'
import { confirmed, connect, fail, loadEvidence, log, signerFromEnv } from '../scripts/lib.mjs'

// BSC testnet ACL from @fhevm/solidity/config/ZamaConfig.sol.
const ACL = '0x9Adac873Ae2f737AF011f0778305Cff0B220ac36'

async function main() {
  const provider = await connect()
  const record = loadEvidence().records.find((r) => r.flow === 'honest')
  if (!record) throw new Error('No funded invoice published')
  const supplier = signerFromEnv('BLINDFILL_DEMO_WALLET_KEY', provider)
  const auditor = signerFromEnv('BLINDFILL_AUDITOR_KEY', provider)
  if (supplier.address !== record.supplier) throw new Error('Use the recorded supplier’s wallet')
  if ([record.supplier, record.customer, ...record.lenders].includes(auditor.address)) throw new Error('Use a separate auditor wallet')
  const { fill, d } = contracts(supplier)
  if (!(await fill.isAuditor(record.invoiceId, auditor.address))) {
    if (!confirmed()) return log('Dry run only. Set BLINDFILL_CONFIRM=yes to send.')
    const receipt = await makeSender(supplier, provider).send(fill.addAuditor.populateTransaction(record.invoiceId, auditor.address))
    log('Auditor added', receipt.hash)
  }
  const v = await fill.invoice(record.invoiceId)
  const sdk = makeClient(auditor, node())
  try {
    let seen
    for (let i = 0; i < 12 && !seen; i++) {
      seen = await decryptHandles(sdk, d.blindFill, [['amount', v.amount], ['fee', v.fee], ['advance', v.advance]]).catch(() => null)
      if (!seen) await new Promise((r) => setTimeout(r, 5000))
    }
    if (!seen) throw new Error('The auditor could not decrypt the invoice')
    const { claimed, fee, advance } = record.demo
    if (String(seen.amount) !== claimed || String(seen.fee) !== fee || String(seen.advance) !== advance) throw new Error('The auditor read different values')
    log('Auditor reads amount, fee and advance')
    const acl = new Contract(ACL, ['function isAllowed(bytes32,address) view returns (bool)'], provider)
    const quotes = await Promise.all([1, 2, 3].map((slot) => fill.quoteOf(record.invoiceId, slot)))
    const sealed = [v.limit, v.fingerprint, ...quotes.map((q) => q.fee)]
    const permissions = await Promise.all(sealed.map((handle) => acl.isAllowed(handle, auditor.address)))
    if (permissions.some(Boolean)) throw new Error('The auditor has unexpected decryption rights')
    log('ACL denies the fee limit, fingerprint and individual quote handles')
  } finally {
    sdk.dispose()
    provider.destroy()
  }
}

main().catch(fail)
