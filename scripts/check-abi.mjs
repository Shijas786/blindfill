// Fails the build if the hand-written ABI in web/chain.js drifts from the compiled contracts.
import { Interface } from 'ethers'
import { BLINDFILL_ABI, TOKEN_ABI } from '../web/chain.js'
import { artifact } from './lib.mjs'

const fill = new Interface(artifact('BlindFill').abi)
const token = new Interface(artifact('DemoConfidentialToken').abi)
const problems = []

function compare(label, mine, compiled, extraErrors = []) {
  const known = new Set()
  compiled.forEachFunction((f) => known.add('function ' + f.format('full')))
  compiled.forEachEvent((e) => known.add('event ' + e.format('full')))
  for (const iface of [compiled, ...extraErrors]) iface.forEachError((e) => known.add('error ' + e.format('full')))
  const ours = new Interface(mine)
  const check = (kind, f) => {
    const sig = kind + ' ' + f.format('full')
    if (!known.has(sig)) problems.push(`${label}: ${sig}`)
  }
  ours.forEachFunction((f) => check('function', f))
  ours.forEachEvent((e) => check('event', e))
  ours.forEachError((e) => check('error', e))
}

compare('BlindFill', BLINDFILL_ABI, fill, [token])
compare('DemoConfidentialToken', TOKEN_ABI, token)
if (problems.length) {
  console.error('ABI drift between web/chain.js and the compiled contracts:\n' + problems.join('\n'))
  process.exit(1)
}
console.log('web/chain.js ABI matches the compiled contracts')
