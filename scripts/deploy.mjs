// Deploys the two demo confidential tokens and BlindFill to BSC testnet.
// Dry run by default: prints a gas quote. Set BLINDFILL_CONFIRM=yes to send.
import { ContractFactory, Contract, keccak256, zeroPadValue } from 'ethers'
import { BLINDFILL_ABI } from '../web/chain.js'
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

const statePath = root + 'deploy.local.json'

async function main() {
  const provider = await connect()
  const existing = loadEvidence().deployment
  if (existing && process.env.BLINDFILL_REDEPLOY !== 'yes') {
    log('Already deployed at', existing.blindFill, '(set BLINDFILL_REDEPLOY=yes to replace it)')
    return
  }
  const deployer = signerFromEnv('BLINDFILL_DEPLOYER_KEY', provider)
  const tokenArt = artifact('DemoConfidentialToken')
  const fillArt = artifact('BlindFill')
  const tokenFactory = new ContractFactory(tokenArt.abi, tokenArt.bytecode.object, deployer)
  const fillFactory = new ContractFactory(fillArt.abi, fillArt.bytecode.object, deployer)

  const price = await gasPrice(provider)
  const balance = await provider.getBalance(deployer.address)
  const placeholder = [deployer.address, '0x000000000000000000000000000000000000dEaD']
  const gas = [
    await deployer.estimateGas(await tokenFactory.getDeployTransaction('BlindFill Mock EUR', 'mEUR')),
    await deployer.estimateGas(await tokenFactory.getDeployTransaction('BlindFill Mock USD', 'mUSD')),
    await deployer.estimateGas(await fillFactory.getDeployTransaction(...placeholder)),
  ]
  const total = (gas.reduce((a, b) => a + b, 0n) * 12n * price) / 10n
  log('Deployer', deployer.address, 'balance', tbnb(balance))
  log('Quote: 3 deployments,', gas.join(' + '), 'gas at', price.toString(), 'wei/gas, up to', tbnb(total))
  if (total > budgetLimit()) throw new Error('Quote exceeds BLINDFILL_MAX_TBNB')
  if (balance < total) throw new Error('Deployer balance is below the quote')
  if (!confirmed()) {
    log('Dry run only. Set BLINDFILL_CONFIRM=yes to send.')
    return
  }

  const state = readJson(statePath, {})
  const sender = new Sender({ provider, state, save: () => writeJson(statePath, state), price, limit: budgetLimit() })
  const eur = await sender.run('deploy:eur', deployer, () =>
    tokenFactory.getDeployTransaction('BlindFill Mock EUR', 'mEUR'),
  )
  const usd = await sender.run('deploy:usd', deployer, () =>
    tokenFactory.getDeployTransaction('BlindFill Mock USD', 'mUSD'),
  )
  const fill = await sender.run('deploy:blindfill', deployer, () =>
    fillFactory.getDeployTransaction(eur.contractAddress, usd.contractAddress),
  )

  const contract = new Contract(fill.contractAddress, BLINDFILL_ABI, provider)
  if ((await contract.eur()) !== eur.contractAddress || (await contract.usd()) !== usd.contractAddress) {
    throw new Error('Deployed BlindFill is bound to unexpected tokens')
  }
  const code = await provider.getCode(fill.contractAddress)
  const words = [zeroPadValue(eur.contractAddress, 32), zeroPadValue(usd.contractAddress, 32)]
  if (!matchesBuild(fillArt, code, words)) throw new Error('On-chain code differs from the local build')
  const tokenCode = (await provider.getCode(eur.contractAddress)).toLowerCase()
  if (tokenCode !== tokenArt.deployedBytecode.object.toLowerCase()) throw new Error('Token code differs from the local build')

  saveEvidence({
    deployment: {
      blindFill: fill.contractAddress,
      eur: eur.contractAddress,
      usd: usd.contractAddress,
      deployer: deployer.address,
      block: fill.blockNumber,
      runtimeHash: keccak256(code),
      txs: { eur: eur.hash, usd: usd.hash, blindFill: fill.hash },
    },
    records: [],
  })
  log('BlindFill', fill.contractAddress, 'published to web/evidence.json')
}

main().catch(fail)
