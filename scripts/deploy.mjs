// Deploys BlindFill (paying in Zama's cUSDCMock) and its demo customer and lenders to BSC testnet.
// Dry run by default: prints a gas quote. Set BLINDFILL_CONFIRM=yes to send.
import { ContractFactory, Contract, keccak256, zeroPadValue } from 'ethers'
import { BLINDFILL_ABI, CUSDC_ABI, CUSDC_MOCK, DEMO_DESK_ABI } from '../web/chain.js'
import {
  Sender,
  artifact,
  budgetLimit,
  confirmed,
  connect,
  fail,
  gasPrice,
  loadEvidence,
  log,
  matchesBuild,
  readJson,
  root,
  saveEvidence,
  signerFromEnv,
  tbnb,
  writeJson,
} from './lib.mjs'

// Reads BlindFill in its constructor, so it cannot be estimated before BlindFill exists.
const DEMO_DESK_GAS = 9_000_000n
const statePath = root + 'deploy.local.json'

async function main() {
  const provider = await connect()
  const existing = loadEvidence().deployment
  if (existing && process.env.BLINDFILL_REDEPLOY !== 'yes') {
    log('Already deployed at', existing.blindFill, '(set BLINDFILL_REDEPLOY=yes to replace it)')
    return
  }
  const deployer = signerFromEnv('BLINDFILL_DEPLOYER_KEY', provider)
  const fillArt = artifact('BlindFill')
  const deskArt = artifact('DemoDesk')
  const deskFactory = new ContractFactory(deskArt.abi, deskArt.bytecode.object, deployer)
  const fillFactory = new ContractFactory(fillArt.abi, fillArt.bytecode.object, deployer)

  const price = await gasPrice(provider)
  const balance = await provider.getBalance(deployer.address)
  if (Number(await new Contract(CUSDC_MOCK, CUSDC_ABI, provider).decimals()) !== 6) throw new Error('cUSDCMock does not use 6 decimals')
  const gas = [
    await deployer.estimateGas(await fillFactory.getDeployTransaction(CUSDC_MOCK)),
    DEMO_DESK_GAS,
  ]
  const total = (gas.reduce((a, b) => a + b, 0n) * 12n * price) / 10n
  log('Deployer', deployer.address, 'balance', tbnb(balance))
  log('Quote: 2 deployments,', gas.join(' + '), 'gas at', price.toString(), 'wei/gas, up to', tbnb(total))
  if (total > budgetLimit()) throw new Error('Quote exceeds BLINDFILL_MAX_TBNB')
  if (balance < total) throw new Error('Deployer balance is below the quote')
  if (!confirmed()) {
    log('Dry run only. Set BLINDFILL_CONFIRM=yes to send.')
    return
  }

  const state = readJson(statePath, {})
  const sender = new Sender({ provider, state, save: () => writeJson(statePath, state), price, limit: budgetLimit() })
  const fill = await sender.run('deploy:blindfill', deployer, () => fillFactory.getDeployTransaction(CUSDC_MOCK))
  const desk = await sender.run('deploy:demodesk', deployer, () => deskFactory.getDeployTransaction(fill.contractAddress))

  const contract = new Contract(fill.contractAddress, BLINDFILL_ABI, provider)
  if ((await contract.usd()) !== CUSDC_MOCK) throw new Error('Deployed BlindFill is bound to an unexpected token')
  const demoDesk = new Contract(desk.contractAddress, DEMO_DESK_ABI, provider)
  if ((await demoDesk.fill()) !== fill.contractAddress) throw new Error('Demo desk is bound to another BlindFill')
  const code = await provider.getCode(fill.contractAddress)
  if (!matchesBuild(fillArt, code, [zeroPadValue(CUSDC_MOCK, 32)])) throw new Error('On-chain code differs from the local build')

  saveEvidence({
    deployment: {
      blindFill: fill.contractAddress,
      usd: CUSDC_MOCK,
      demoDesk: desk.contractAddress,
      demoCustomer: await demoDesk.customer(),
      demoLenders: [[...(await demoDesk.lenders(0))], [...(await demoDesk.lenders(1))]],
      deployer: deployer.address,
      block: fill.blockNumber,
      runtimeHash: keccak256(code),
      txs: { blindFill: fill.hash, demoDesk: desk.hash },
    },
    records: [],
  })
  log('BlindFill', fill.contractAddress, 'published to web/evidence.json')
}

main().catch(fail)
