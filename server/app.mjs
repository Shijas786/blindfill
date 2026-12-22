// HTTP layer for fresh demo runs. One run at a time: a second visitor watches the run in progress.
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'

const KEEP = 20

/**
 * @param {object} o
 * @param {(emit: Function) => Promise<object[]>} o.run sends one full demo run, resolves to its records
 * @param {() => Promise<bigint>} o.balance wallet balance in wei
 * @param {bigint} o.minBalance below this no new run starts
 */
export function makeApp({ run, balance, minBalance, limiter, origins = [], describe = (e) => String(e?.message ?? e), log = () => {} }) {
  const runs = new Map()
  let active = null
  let starting = false
  let gas = { at: 0, wei: 0n }

  async function hasGas() {
    if (Date.now() - gas.at > 15_000) gas = { at: Date.now(), wei: await balance() }
    return gas.wei >= minBalance
  }

  function start(ip) {
    const id = randomUUID()
    const entry = { id, state: 'running', events: [], records: null, error: null, startedAt: Date.now() }
    runs.set(id, entry)
    while (runs.size > KEEP) runs.delete(runs.keys().next().value)
    active = entry
    limiter.add(ip)
    const emit = (event) => entry.events.push({ ...event, at: Date.now() - entry.startedAt })
    run(emit)
      .then((records) => Object.assign(entry, { state: 'done', records }))
      .catch((error) => {
        const reason = describe(error)
        log('run failed:', reason)
        if (!entry.events.some((e) => e.tx)) limiter.refund(ip)
        Object.assign(entry, { state: 'failed', error: /insufficient funds/i.test(reason) ? 'out_of_gas' : 'failed' })
      })
      .finally(() => {
        active = null
        gas.at = 0
      })
    return entry
  }

  async function route(req) {
    const url = new URL(req.url, 'http://x')
    if (req.method === 'GET' && url.pathname === '/status') {
      if (active) return [200, { state: 'running', runId: active.id }]
      return [200, { state: (await hasGas()) ? 'ready' : 'out_of_gas' }]
    }
    if (req.method === 'POST' && url.pathname === '/runs') {
      if (origins.length && !origins.includes(req.headers.origin)) return [403, { code: 'origin' }]
      if (active) return [200, { runId: active.id, joined: true }]
      const ip = String(req.headers['x-real-ip'] ?? req.socket.remoteAddress)
      const wait = limiter.check(ip)
      if (wait) return [429, { code: 'rate_limited', retryAfter: Math.ceil(wait / 1000) }]
      if (starting) return [503, { code: 'busy' }]
      starting = true
      try {
        if (!(await hasGas())) return [503, { code: 'out_of_gas' }]
        return [201, { runId: start(ip).id, joined: false }]
      } finally {
        starting = false
      }
    }
    const id = /^\/runs\/([\w-]{36})$/.exec(url.pathname)?.[1]
    if (req.method === 'GET' && id) {
      const entry = runs.get(id)
      if (!entry) return [404, { code: 'not_found' }]
      const after = Math.max(0, Number(url.searchParams.get('after')) || 0)
      return [200, { state: entry.state, error: entry.error, events: entry.events.slice(after), records: entry.records }]
    }
    return [404, { code: 'not_found' }]
  }

  return createServer(async (req, res) => {
    req.resume()
    const { origin } = req.headers
    if (origin && (!origins.length || origins.includes(origin))) {
      res.setHeader('access-control-allow-origin', origin)
      res.setHeader('vary', 'origin')
    }
    if (req.method === 'OPTIONS') return res.writeHead(204, { 'access-control-allow-methods': 'GET, POST' }).end()
    let out
    try {
      out = await route(req)
    } catch (error) {
      log('request failed:', describe(error))
      out = [502, { code: 'unavailable' }]
    }
    res.writeHead(out[0], { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(out[1]))
  })
}
