/** Unit specs for the system machine, which watches CI on main and dispatches one run per new head (#772). */
import { expect, test } from 'vitest';
import { type Run, type SystemInput, systemMachine, systemState } from '../src/index.js';

const HOUR = 60 * 60 * 1000;
const now = Date.parse('2026-12-03T12:00:00Z');
const ago = (ms: number) => new Date(now - ms).toISOString();

const green: Run = { status: 'completed', conclusion: 'success', createdAt: ago(2 * HOUR), headSha: 'a' };

const base: SystemInput = { lastRun: green, head: 'b', fixPassed: false };

/** One case per branch of the design. A failed run files no issue and waits for new commits (#1809), and new commits test at once with no timer. */
test.each<[string, Partial<SystemInput>, string]>([
  ['no run yet', { lastRun: null }, 'GO'],
  ['the last run is in progress', { lastRun: { ...green, status: 'in_progress', conclusion: '' } }, 'STOP'],
  ['the last run is queued', { lastRun: { ...green, status: 'queued', conclusion: '' } }, 'STOP'],
  ['a failed run with no new commits waits, with no issue to file', { lastRun: { ...green, conclusion: 'failure' }, head: 'a' }, 'STOP'],
  ['a timed-out run with no new commits waits', { lastRun: { ...green, conclusion: 'cancelled' }, head: 'a' }, 'STOP'],
  ['a failed run with new commits on main tests them', { lastRun: { ...green, conclusion: 'failure' } }, 'GO'],
  ["a failed run whose new head is the latest fix's green code counts as green", { lastRun: { ...green, conclusion: 'failure' }, fixPassed: true }, 'STOP'],
  ['a green run with no new commits waits', { head: 'a' }, 'STOP'],
  ['a green run with new commits tests them', {}, 'GO'],
  ['a green run 10 minutes old with new commits tests them, with no timer', { lastRun: { ...green, createdAt: ago(10 * 60 * 1000) } }, 'GO'],
])('It follows the design: %s', (_, input, state) => {
  expect(systemState({ ...base, ...input })).toBe(state);
});

/** Under trains main is never tested, whatever its last run, since a train lands only once its tests pass (#1924). */
test.each<[string, Partial<SystemInput>]>([
  ['no run yet', { lastRun: null }],
  ['a green run with new commits', {}],
  ['a failed run with new commits', { lastRun: { ...green, conclusion: 'failure' } }],
])('Under trains it never tests main, since a train lands only when its tests pass: %s', (_, input) => {
  expect(systemState({ ...base, ...input, trains: true })).toBe('STOP');
});

const once = async function* once<T>(value: T) {
  yield value;
};

// Each value after a timer, so the `once` inputs are all in before lastRun changes.
const from = async function* from<T>(...values: T[]) {
  for (const value of values) {
    await new Promise(resolve => {
      setTimeout(resolve, 0);
    });
    yield value;
  }
};

/** The decision function is wired into a machine over async inputs: a new head goes, then a run on it stops further dispatch. */
test('It is a machine over async inputs', async () => {
  const seen: string[] = [];
  const states = systemMachine({
    lastRun: from<Run | null>(green, { ...green, conclusion: 'failure', headSha: 'b' }),
    head: once('b'),
    fixPassed: once(false),
  });
  for await (const state of states) {
    seen.push(state);
  }
  expect(seen).toEqual(['GO', 'STOP']);
});
