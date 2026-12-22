import test from 'node:test';
import assert from 'node:assert/strict';
import evidence from '../evidence.json' with { type: 'json' };
import { recordsToEvents } from '../js/demo-state.js';
import { createReplay } from '../js/replay.js';

const events = recordsToEvents(evidence.records);

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const seen = [];
  const finish = t.mock.fn();
  const replay = createReplay(events, (event) => seen.push({ event, time: Date.now() }), finish);
  replay.start();
  return { replay, seen, finish, tick: (ms) => t.mock.timers.tick(ms) };
}

test('replay holds the payout and both refusals before changing invoices', (t) => {
  const { seen, finish, tick } = setup(t);
  for (let i = 0; i < 3600; i++) tick(10);
  assert.deepEqual(seen.map(({ event }) => event), events);
  const holds = seen.slice(1).flatMap(({ event, time }, i) =>
    event.flow !== seen[i].event.flow ? [time - seen[i].time] : []);
  assert.deepEqual(holds, [3000, 3000, 3000]);
  assert.ok(seen.at(-1).time >= 30000 && seen.at(-1).time <= 33000);
  assert.equal(finish.mock.callCount(), 1);
});

test('resume waits only the time left in the paused step', (t) => {
  const { replay, seen, tick } = setup(t);
  tick(900);
  replay.toggle();
  tick(60000);
  assert.equal(replay.paused, true);
  replay.toggle();
  tick(199);
  assert.equal(seen.length, 1);
  tick(1);
  assert.equal(seen[1].event, events[1]);
});

test('restarting or skipping cancels the old replay, even while paused', (t) => {
  const { replay, seen, tick, finish } = setup(t);
  tick(600);
  replay.start();
  tick(600);
  assert.equal(seen.length, 2);
  replay.toggle();
  replay.start();
  assert.equal(replay.paused, false);
  replay.stop();
  tick(60000);
  assert.equal(seen.length, 3);
  assert.equal(finish.mock.callCount(), 0);
});
