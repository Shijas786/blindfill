// Re-verifies every published record against BSC testnet and rewrites the
// public proof file with whitelisted fields only (addresses, tx hashes, verdict).
//   node scripts/export.mjs [output.json]   (default: web/evidence.json)
import { resolve } from 'node:path'
import { verifyEvidence } from '../web/chain.js'
import { evidencePath, fail, loadEvidence, log, rpcUrl, saveEvidence, writeJson } from './lib.mjs'

async function main() {
  const ev = loadEvidence()
  if (!ev.deployment) {
    log('No deployment published yet; nothing to export.')
    return
  }
  let bad = 0
  for (const record of ev.records) {
    const result = await verifyEvidence(record, { rpc: rpcUrl() })
    log(`${record.flow} invoice ${record.invoiceId}: ${result.ok ? `verified (${result.outcome})` : 'FAILED: ' + result.error}`)
    if (!result.ok) bad++
  }
  if (bad) throw new Error(`${bad} record(s) failed verification; nothing written`)
  const clean = saveEvidence(ev)
  const out = process.argv[2] ? resolve(process.argv[2]) : evidencePath
  if (out !== evidencePath) writeJson(out, clean)
  log(`Exported ${clean.records.length} record(s) to ${out}`)
}

main().catch(fail)
