// Reading time is independent of motion preferences. Hold the result before switching invoices.
function dwell(event, next) {
  if (event.state === 'start') return 1100;
  if (event.flow !== next.flow) return 3000;
  return event.step === 'decide' ? 1900 : 850;
}

export function createReplay(events, apply, finish) {
  let index = 0;
  let timer;
  let deadline;
  let remaining;

  function schedule(ms) {
    deadline = Date.now() + ms;
    timer = setTimeout(advance, ms);
  }

  function advance() {
    const event = events[index++];
    apply(event);
    if (index === events.length) finish();
    else schedule(dwell(event, events[index]));
  }

  function stop() {
    clearTimeout(timer);
    remaining = undefined;
  }

  return {
    start() {
      stop();
      index = 0;
      if (events.length) advance();
      else finish();
    },
    get paused() { return remaining !== undefined; },
    toggle() {
      if (this.paused) {
        schedule(remaining);
        remaining = undefined;
      } else {
        clearTimeout(timer);
        remaining = Math.max(0, deadline - Date.now());
      }
    },
    stop,
  };
}
