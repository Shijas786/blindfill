// Runs the site's three demo invoices once and publishes them as the replay in web/evidence.json.
// Dry run by default. BLINDFILL_CONFIRM=yes sends.
import { node } from '@zama-fhe/sdk/node'
import { formatEther } from 'ethers'
import { makeClient, verifyEvidence } from '../web/chain.js'
import { makeSender, runDemo } from './server/runner.mjs'
import { cleanRecord, confirmed, connect, fail, loadEvidence, log, rpcUrl, saveEvidence, signerFromEnv, tbnb } from '../scripts/lib.mjs'

async function main() {
  const provider = await connect()
  const { deployment } = loadEvidence()
  if (!deployment) throw new Error('Deploy first (npm run deploy)')
  const signer = signerFromEnv('BLINDFILL_DEMO_WALLET_KEY', provider)
  log('Demo wallet', signer.address, 'has', tbnb(await provider.getBalance(signer.address)))
  if (!confirmed()) return log('Dry run only. Set BLINDFILL_CONFIRM=yes to send.')
  const sdk = makeClient(signer, node())
  try {
    const sender = makeSender(signer, provider)
    const started = Date.now()
    const emit = (e) => log(`${((Date.now() - started) / 1000).toFixed(1)}s`, JSON.stringify(e))
    const records = (await runDemo({ signer, sdk, provider, sender, emit })).map(cleanRecord)
    log('Gas spent:', formatEther(sender.spent), 'tBNB')
    for (const record of records) {
      const result = await verifyEvidence(record, { rpc: rpcUrl() })
      log(record.flow, result.ok ? 'verified' : 'FAILED: ' + result.error)
      if (!result.ok) throw new Error('A record did not verify; nothing published')
    }
    saveEvidence({ deployment, records })
    log('Published to web/evidence.json')
  } finally {
    sdk.dispose()
    provider.destroy()
  }
}

main().catch(fail)
