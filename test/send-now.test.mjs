import assert from 'node:assert/strict';
import test from 'node:test';

import { sendQueuedNow } from '../index.js';
import { queuedTurnIds } from '../queue-ids.js';

function message(id) {
  return { id, content: [{ type: 'text', text: id }] };
}

/**
 * Inbox plus the 0.2.2 wake shape sendQueuedNow relies on:
 * idle followup claims the first next-turn synchronously; a followup after
 * cancel only appends and latches the wake.
 */
function fakeAgent(phaseKind, nextTurn, nextStep = []) {
  const state = {
    'next-turn': [...nextTurn],
    'next-step': [...nextStep],
  };
  const calls = [];
  const phase = {
    kind: phaseKind,
    abort: { signal: { aborted: false } },
    wakeRequested: false,
  };
  const inbox = {
    get nextTurn() { return state['next-turn']; },
    get nextStep() { return state['next-step']; },
    remove(id) {
      for (const target of ['next-turn', 'next-step']) {
        const index = state[target].findIndex((item) => item.id === id);
        if (index < 0) continue;
        state[target].splice(index, 1);
        calls.push(`remove:${id}`);
        return true;
      }
      return false;
    },
    append(target, item) {
      if (state[target].some((pending) => pending.id === item.id) || state[target === 'next-turn' ? 'next-step' : 'next-turn'].some((pending) => pending.id === item.id)) {
        throw new Error(`message "${item.id}" is already pending`);
      }
      state[target].push(item);
      calls.push(`append:${target}:${item.id}`);
    },
  };
  return {
    calls,
    phase,
    inbox,
    claimed: [],
    cancel(_cause, options) {
      calls.push(`cancel:${options?.keepInbox === true ? 'keep' : 'drop'}`);
      phase.abort.signal.aborted = true;
    },
    followup(item) {
      calls.push(`followup:${item.id}`);
      if (phase.kind === 'running' && phase.abort.signal.aborted !== true) {
        throw new Error('followup while running would only queue');
      }
      inbox.append('next-turn', item);
      if (phase.kind === 'idle') {
        const claimed = state['next-turn'].shift();
        this.claimed.push(claimed);
        calls.push(`claim:${claimed?.id}`);
        phase.kind = 'running';
      } else {
        phase.wakeRequested = true;
      }
    },
  };
}

test('idle send claims the chosen row and keeps the others behind it', () => {
  const first = message('a');
  const chosen = message('b');
  const third = message('c');
  const agent = fakeAgent('idle', [first, chosen, third]);

  const result = sendQueuedNow(agent, 'b');

  assert.deepEqual(result, { interrupted: false });
  assert.deepEqual(agent.claimed.map((item) => item.id), ['b']);
  assert.deepEqual(agent.inbox.nextTurn.map((item) => item.id), ['a', 'c']);
  assert.ok(agent.calls.indexOf('followup:b') < agent.calls.indexOf('append:next-turn:a'));
});

test('running send interrupts before the chosen row is reinserted', () => {
  const chosen = message('b');
  const other = message('a');
  const agent = fakeAgent('running', [other, chosen]);

  const result = sendQueuedNow(agent, 'b');

  assert.deepEqual(result, { interrupted: true });
  assert.equal(agent.phase.abort.signal.aborted, true);
  assert.equal(agent.phase.wakeRequested, true);
  assert.deepEqual(agent.claimed, []);
  assert.deepEqual(agent.inbox.nextTurn.map((item) => item.id), ['b', 'a']);
  const cancelAt = agent.calls.indexOf('cancel:keep');
  const followupAt = agent.calls.indexOf('followup:b');
  assert.ok(cancelAt >= 0 && cancelAt < followupAt);
});

test('a next-step row is promoted ahead of the turn queue', () => {
  const queued = message('a');
  const steered = message('s');
  const agent = fakeAgent('idle', [queued], [steered]);

  sendQueuedNow(agent, 's');

  assert.deepEqual(agent.claimed.map((item) => item.id), ['s']);
  assert.deepEqual(agent.inbox.nextTurn.map((item) => item.id), ['a']);
  assert.deepEqual(agent.inbox.nextStep, []);
});

test('a missing row leaves the inbox untouched', () => {
  const agent = fakeAgent('idle', [message('a')]);
  assert.throws(() => sendQueuedNow(agent, 'missing'), /no longer pending/);
  assert.deepEqual(agent.inbox.nextTurn.map((item) => item.id), ['a']);
  assert.deepEqual(agent.calls, []);
});

test('a failed followup restores the original inbox', () => {
  const agent = fakeAgent('idle', [message('a'), message('b')]);
  agent.followup = () => { throw new Error('boom'); };
  assert.throws(() => sendQueuedNow(agent, 'b'), /boom/);
  assert.deepEqual(agent.inbox.nextTurn.map((item) => item.id), ['a', 'b']);
});

test('maintenance is refused', () => {
  const agent = fakeAgent('maintenance', [message('a')]);
  assert.throws(() => sendQueuedNow(agent, 'a'), /maintenance/);
  assert.deepEqual(agent.inbox.nextTurn.map((item) => item.id), ['a']);
});

test('queuedTurnIds drops rows already echoed in the transcript', () => {
  const inbox = {
    'next-turn': [
      { id: 'keep', source: { kind: 'user', rpcId: 'r1' } },
      { id: 'echoed', source: { kind: 'user', rpcId: 'r2' } },
      { id: 'task', source: { kind: 'task' } },
    ],
  };
  assert.deepEqual(queuedTurnIds(inbox, [
    { placement: 'transcript', requestId: 'r2' },
    { placement: 'queued', requestId: 'r1' },
  ]), ['keep', 'task']);
  assert.deepEqual(queuedTurnIds(inbox, []), ['keep', 'echoed', 'task']);
});
