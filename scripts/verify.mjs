// Read-only check of every published settlement record. No keys needed.
import { getEvidence, verifyEvidence } from '../web/chain.js'
import { fail, log, rpcUrl } from './lib.mjs'

async function main() {
  const records = await getEvidence()
  if (!records.length) {
    log('No public settlement records yet.')
    return
  }
  for (const record of records) {
    const result = await verifyEvidence(record, { rpc: rpcUrl() })
    const status = result.ok ? `${result.outcome}, winner slot ${result.winner}` : result.unavailable ? 'NOT CONFIRMED' : 'FAILED'
    log(`${record.scenario} order ${record.orderId} -> ${status}`)
    for (const c of result.checks) log(`  ${c.ok ? 'ok  ' : 'FAIL'} ${c.label}`)
    if (!result.ok) {
      log('  reason:', result.error)
      process.exitCode = 1
    }
  }
}

main().catch(fail)
