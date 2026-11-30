import * as assert from 'node:assert/strict';
import test from 'node:test';

import { ClosedTerminalStack, type TimerApi } from './closedTerminals.ts';

/** Manual timers: a test fires them by handle. */
function createTimers() {
  const pending = new Map<number, () => void>();
  let next = 1;
  const api: TimerApi = {
    set(callback) {
      const handle = next++;
      pending.set(handle, callback);
      return handle;
    },
    clear(handle) {
      pending.delete(handle);
    },
  };
  return {
    api,
    pending,
    fireAll() {
      for (const [handle, callback] of [...pending]) {
        pending.delete(handle);
        callback();
      }
    },
  };
}

test('takeNewest returns the most recently closed item and cancels its timer', () => {
  const timers = createTimers();
  const expired: string[] = [];
  const stack = new ClosedTerminalStack<string>(10, timers.api);

  stack.push('a', 'A', 30_000, (id) => expired.push(id));
  stack.push('b', 'B', 30_000, (id) => expired.push(id));

  assert.equal(stack.takeNewest(() => true), 'B');
  assert.equal(stack.size, 1);
  assert.equal(timers.pending.size, 1);

  timers.fireAll();
  assert.deepEqual(expired, ['a']);
  assert.equal(stack.takeNewest(() => true), null);
});

test('an item expires when its time ends', () => {
  const timers = createTimers();
  const expired: string[] = [];
  const stack = new ClosedTerminalStack<string>(10, timers.api);

  stack.push('a', 'A', 30_000, (id, item) => expired.push(`${id}:${item}`));
  timers.fireAll();

  assert.deepEqual(expired, ['a:A']);
  assert.equal(stack.size, 0);
});

test('a full stack expires the oldest item at once', () => {
  const timers = createTimers();
  const expired: string[] = [];
  const stack = new ClosedTerminalStack<string>(2, timers.api);

  stack.push('a', 'A', 30_000, (id) => expired.push(id));
  stack.push('b', 'B', 30_000, (id) => expired.push(id));
  stack.push('c', 'C', 30_000, (id) => expired.push(id));

  assert.deepEqual(expired, ['a']);
  assert.equal(stack.size, 2);
  assert.equal(timers.pending.size, 2);
});

test('takeNewest skips and expires unusable items, for example an exited shell', () => {
  const timers = createTimers();
  const expired: string[] = [];
  const stack = new ClosedTerminalStack<{ id: string; exited: boolean }>(10, timers.api);

  stack.push('live', { id: 'live', exited: false }, 30_000, (id) => expired.push(id));
  stack.push('dead', { id: 'dead', exited: true }, 30_000, (id) => expired.push(id));

  assert.equal(stack.takeNewest((item) => !item.exited)?.id, 'live');
  assert.deepEqual(expired, ['dead']);
  assert.equal(timers.pending.size, 0);
});

test('takeMatch takes only the matching item and keeps the others waiting', () => {
  const timers = createTimers();
  const expired: string[] = [];
  const stack = new ClosedTerminalStack<string>(10, timers.api);

  stack.push('a', 'A', 30_000, (id) => expired.push(id));
  stack.push('b', 'B', 30_000, (id) => expired.push(id));

  assert.equal(stack.takeMatch((item) => item === 'A'), 'A');
  assert.equal(stack.takeMatch((item) => item === 'X'), null);
  assert.equal(stack.size, 1);
  timers.fireAll();
  assert.deepEqual(expired, ['b']);
});

test('drain removes every item without onExpire and cancels the timers', () => {
  const timers = createTimers();
  const expired: string[] = [];
  const stack = new ClosedTerminalStack<string>(10, timers.api);

  stack.push('a', 'A', 30_000, (id) => expired.push(id));
  stack.push('b', 'B', 30_000, (id) => expired.push(id));

  assert.deepEqual(stack.drain(), ['A', 'B']);
  assert.deepEqual(expired, []);
  assert.equal(timers.pending.size, 0);
  assert.equal(stack.size, 0);
});
