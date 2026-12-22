// Pure state for the judge demo. Live runs and the replay both feed it the same events.

export const FLOWS = ['honest', 'inflated', 'repledged'];
export const STEPS = {
  honest: ['submit', 'confirm', 'decide', 'close', 'settle', 'repay', 'release'],
  inflated: ['submit', 'confirm', 'decide'],
  repledged: ['submit', 'confirm', 'decide'],
};
export const TOTAL_STEPS = Object.values(STEPS).flat().length;

export function initialState() {
  return {
    done: 0,
    // Whether the honest invoice holds a slot in the customer's encrypted list.
    pledged: false,
    active: null,
    flows: Object.fromEntries(FLOWS.map((f) => [f, { demo: null, invoiceId: null, steps: {}, verdict: null, reason: 0, fee: null, advance: null, winner: 0, compared: null, record: null }])),
  };
}

export function reduce(state, event) {
  const flow = state.flows[event.flow];
  if (!flow || !STEPS[event.flow].includes(event.step)) return state;
  const next = { ...flow, steps: { ...flow.steps } };
  if (event.demo) next.demo = event.demo;
  if (event.invoiceId) next.invoiceId = String(event.invoiceId);
  if (event.state === 'start') {
    next.steps[event.step] = { state: 'running' };
    return { ...state, active: { flow: event.flow, step: event.step }, flows: { ...state.flows, [event.flow]: next } };
  }
  const repeat = flow.steps[event.step]?.state === 'done';
  next.steps[event.step] = { state: 'done', tx: event.tx, block: event.block };
  if (event.step === 'confirm') next.compared = event.compared ?? null;
  if (event.step === 'decide') {
    next.verdict = event.accepted ? 'accepted' : 'refused';
    next.reason = event.reason ?? 0;
  }
  if (event.step === 'settle') Object.assign(next, { verdict: 'funded', winner: event.winner, fee: event.fee, advance: event.advance });
  let { pledged } = state;
  if (event.flow === 'honest' && event.step === 'confirm') pledged = true;
  if (event.flow === 'honest' && event.step === 'release') {
    pledged = false;
    next.verdict = 'repaid';
  }
  return { ...state, pledged, active: null, done: state.done + (repeat ? 0 : 1), flows: { ...state.flows, [event.flow]: next } };
}

/** The published records as the events a live run would have sent, in the order they happened. */
export function recordsToEvents(records) {
  const by = Object.fromEntries(records.map((r) => [r.flow, r]));
  if (FLOWS.some((f) => !by[f])) return [];
  const order = [
    ...STEPS.honest.slice(0, 5).map((s) => ['honest', s]),
    ...STEPS.inflated.map((s) => ['inflated', s]),
    ...STEPS.repledged.map((s) => ['repledged', s]),
    ...STEPS.honest.slice(5).map((s) => ['honest', s]),
  ];
  return order.flatMap(([flow, step]) => {
    const r = by[flow];
    const done = { flow, step, state: 'done', invoiceId: r.invoiceId, tx: r.txs[step] };
    if (step === 'confirm') done.compared = flow === 'honest' ? 0 : 1;
    if (step === 'decide') Object.assign(done, { accepted: flow === 'honest' ? 1 : 0, reason: r.demo.reason ?? 0 });
    if (step === 'settle') Object.assign(done, { winner: r.winner, fee: r.demo.fee, advance: r.demo.advance });
    return [{ flow, step, state: 'start', ...(step === 'submit' ? { demo: r.demo } : { invoiceId: r.invoiceId }) }, done];
  });
}

/** Who can read a field. `null` means the value exists only as ciphertext for that viewer. */
export function visible(viewer, flowName, flow) {
  const d = flow.demo;
  if (!d) return {};
  const accepted = ['accepted', 'funded', 'repaid'].includes(flow.verdict);
  const paid = flow.fee != null;
  const has = {
    public: [],
    supplier: ['invoice', 'claimed', 'maxFee', 'fee', 'advance', 'reason'],
    customer: ['books', 'bookInvoice', 'reason'],
    lender: accepted ? ['claimed', 'fee', 'advance'] : [],
    auditor: paid ? ['claimed', 'fee', 'advance'] : [],
  }[viewer] ?? [];
  const values = {
    invoice: d.number, bookInvoice: d.number, claimed: d.claimed, books: d.books, maxFee: d.maxFee,
    fee: flow.fee, advance: flow.advance, reason: flow.reason || null,
  };
  return Object.fromEntries(has.map((k) => [k, values[k] ?? null]));
}
