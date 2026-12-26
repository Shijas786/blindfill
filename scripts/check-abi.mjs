// Fails the build if the hand-written ABI in web/chain.js drifts from the compiled contracts.
import { Interface } from 'ethers'
import { BLINDFILL_ABI, TEST_CUSTOMER_ABI, TEST_DESK_ABI, TEST_LENDER_ABI } from '../web/chain.js'
import { artifact } from './lib.mjs'

const fill = new Interface(artifact('BlindFill').abi)
const problems = []

function compare(label, mine, compiled) {
  const known = new Set()
  compiled.forEachFunction((f) => known.add('function ' + f.format('full')))
  compiled.forEachEvent((e) => known.add('event ' + e.format('full')))
  compiled.forEachError((e) => known.add('error ' + e.format('full')))
  const ours = new Interface(mine)
  const check = (kind, f) => {
    const sig = kind + ' ' + f.format('full')
    if (!known.has(sig)) problems.push(`${label}: ${sig}`)
  }
  ours.forEachFunction((f) => check('function', f))
  ours.forEachEvent((e) => check('event', e))
  ours.forEachError((e) => check('error', e))
}

compare('BlindFill', BLINDFILL_ABI, fill)
compare('TestCounterparties', TEST_DESK_ABI, new Interface(artifact('TestCounterparties').abi))
compare('TestCustomer', TEST_CUSTOMER_ABI, new Interface(artifact('TestCustomer', 'TestCounterparties').abi))
compare('TestLender', TEST_LENDER_ABI, new Interface(artifact('TestLender', 'TestCounterparties').abi))
if (problems.length) {
  console.error('ABI drift between web/chain.js and the compiled contracts:\n' + problems.join('\n'))
  process.exit(1)
}
console.log('web/chain.js ABI matches the compiled contracts')
