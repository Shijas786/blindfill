// Client for the demo server (server/). It holds the test wallet; this page never sees a key.
const DEFAULT_API = 'https://blindfill-demo-production.up.railway.app';
export const DEMO_API = (import.meta.env?.VITE_DEMO_API ?? DEFAULT_API).replace(/\/$/, '');

const minutes = (s) => {
  const m = Math.max(1, Math.ceil(s / 60));
  return m >= 90 ? `${Math.round(m / 60)} hours` : `${m} minute${m === 1 ? '' : 's'}`;
};

/** What to tell the visitor when a live run cannot start or finish. Each one falls back to the replay. */
export function fallbackMessage(code, retryAfter) {
  if (code === 'out_of_gas') return 'The live wallet is out of test gas. It needs a testnet faucet top-up, so here is the recorded run instead.';
  if (code === 'rate_limited') return `You have used your live runs for now. Try again in ${minutes(retryAfter ?? 3600)}. Here is the recorded run instead.`;
  if (code === 'busy') return 'Another live run is starting. Here is the recorded run while you wait.';
  if (code === 'failed') return 'The live run stopped partway: BSC testnet or Zama\u2019s testnet did not answer in time. Here is the recorded run instead.';
  return 'The live runner cannot be reached right now. Here is the recorded run instead.';
}

export class LiveError extends Error {
  constructor(code, retryAfter) {
    super(fallbackMessage(code, retryAfter));
    this.code = code;
  }
}

async function call(path, init, fetcher) {
  let res;
  try {
    res = await fetcher(DEMO_API + path, { ...init, signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new LiveError('unavailable');
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new LiveError(body.code ?? 'unavailable', body.retryAfter);
  return body;
}

export const liveStatus = (fetcher = fetch) => call('/status', {}, fetcher);

/** Starts or joins a run, hands each event to `onEvent`, and resolves to the finished records. */
export async function runLive({ onEvent, onJoin, isCurrent = () => true, fetcher = (...a) => fetch(...a), delay = 1200 }) {
  const { runId, joined } = await call('/runs', { method: 'POST' }, fetcher);
  if (joined) onJoin?.();
  let after = 0;
  let misses = 0;
  while (isCurrent()) {
    let r;
    try {
      r = await call(`/runs/${runId}?after=${after}`, {}, fetcher);
      misses = 0;
    } catch (error) {
      if (++misses >= 5 || error.code === 'not_found') throw error;
      await new Promise((ok) => setTimeout(ok, delay));
      continue;
    }
    if (!isCurrent()) break;
    after += r.events.length;
    r.events.forEach(onEvent);
    if (r.state === 'done') return r.records;
    if (r.state === 'failed') throw new LiveError(r.error);
    await new Promise((ok) => setTimeout(ok, delay));
  }
  return null;
}
