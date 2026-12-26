// Demo server: sends fresh runs from a small testnet wallet so visitors need none.
// Env: BLINDFILL_DEMO_WALLET_KEY (required), PORT, DEMO_ORIGINS, BSC_TESTNET_RPC.
import { node } from '@zama-fhe/sdk/node'
import { parseEther } from 'ethers'
import { errorMessage, makeClient } from '../../web/chain.js'
import { cleanRecord, connect, log, redact, signerFromEnv } from '../../scripts/lib.mjs'
import { makeApp } from './app.mjs'
import { makeLimiter } from './limits.mjs'
import { runDemo, sweep } from './runner.mjs'

const ORIGINS = (process.env.DEMO_ORIGINS ?? 'https://blindfill-invoices.vercel.app,https://shijas786.github.io').split(',').filter(Boolean)
// A run costs about 0.0013 tBNB at 0.1 gwei.
const MIN_BALANCE = parseEther('0.0025')

const provider = await connect()
const signer = signerFromEnv('BLINDFILL_DEMO_WALLET_KEY', provider)
const sdk = makeClient(signer, node())
const describe = (error) => redact(errorMessage(error))

// Runs and sweeps share one wallet, so they take turns.
let turn = Promise.resolve()
const alone = (work) => {
  const next = turn.then(work)
  turn = next.catch(() => {})
  return next
}
const clean = () => sweep({ signer, sdk, provider, log })
alone(clean).catch((error) => log('sweep failed:', describe(error)))

const app = makeApp({
  run: (emit) =>
    alone(async () => {
      try {
        return (await runDemo({ signer, sdk, provider, emit })).map(cleanRecord)
      } catch (error) {
        alone(clean).catch(() => {})
        throw error
      }
    }),
  balance: () => provider.getBalance(signer.address),
  minBalance: MIN_BALANCE,
  limiter: makeLimiter(),
  origins: ORIGINS,
  describe,
  log,
})
app.listen(Number(process.env.PORT ?? 8787), () => log('Demo server for', signer.address))
