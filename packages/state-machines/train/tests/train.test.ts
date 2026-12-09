/** Unit specs for the train machine, which builds the train branch and its pull request into main under merge = "train" (#1799). */
import { expect, test } from 'vitest';
import { type Feeder, type Train, type TrainInput, trainMachine, trainState } from '../src/index.js';

const feeder = (head: string, more: Partial<Feeder> = {}): Feeder => ({ head, merged: false, conflicting: false, waited: 0, ...more });

const minutes = (n: number) => n * 60_000;

const riding: Train = { ci: 'success', behind: false, autoMerge: true, riders: ['a'], leftOut: [] };

const base: TrainInput = { feeders: [feeder('a')], train: riding };

/**
 * One case per branch of the design. A train in flight is never rebuilt, and a failed train rebuilds only when something changed, so it doesn't retest the same failure.
 * Pull requests that pile up behind a train in flight start another train once three wait or one has waited over 30 minutes (#2217).
 * Nothing that starts a train run happens while a train run waits for a runner (#2330).
 */
test.each<[string, Partial<TrainInput>, string]>([
  ['no train PR and no open PRs', { feeders: [], train: null }, 'WAIT'],
  ['no train PR and an open PR builds the train', { train: null }, 'BUILD'],
  ['after the train PR merges, the next train is built from main', { feeders: [feeder('a', { merged: true }), feeder('b')], train: null }, 'BUILD'],
  ['no train PR and only PRs already on main', { feeders: [feeder('a', { merged: true })], train: null }, 'WAIT'],
  ['no train PR and only PRs that conflict with main', { feeders: [feeder('a', { conflicting: true })], train: null }, 'WAIT'],
  ["the train's CI is in flight", { train: { ...riding, ci: 'pending' } }, 'WAIT'],
  ["a new PR waits while the train's CI is in flight", { feeders: [feeder('a'), feeder('b')], train: { ...riding, ci: 'pending' } }, 'WAIT'],
  ["a rider's new commit waits while the train's CI is in flight", { feeders: [feeder('a2')], train: { ...riding, ci: 'pending' } }, 'WAIT'],
  ['a train behind main waits while its CI is in flight', { train: { ...riding, ci: 'pending', behind: true } }, 'WAIT'],
  ["two new PRs wait while the train's CI is in flight", { feeders: [feeder('a'), feeder('b'), feeder('c')], train: { ...riding, ci: 'pending' } }, 'WAIT'],
  [
    "three new PRs start another train while the train's CI is in flight (#2217)",
    { feeders: [feeder('a'), feeder('b'), feeder('c'), feeder('d')], train: { ...riding, ci: 'pending' } },
    'NEXT',
  ],
  [
    'a new PR that has waited over 30 minutes starts another train (#2217)',
    { feeders: [feeder('a'), feeder('b', { waited: minutes(31) })], train: { ...riding, ci: 'pending' } },
    'NEXT',
  ],
  [
    'a rider that has waited over 30 minutes is already on the train in flight',
    { feeders: [feeder('a', { waited: minutes(31) })], train: { ...riding, ci: 'pending' } },
    'WAIT',
  ],
  [
    'PRs on main or conflicting with it do not count toward another train',
    {
      feeders: [feeder('a'), feeder('b'), feeder('c', { merged: true }), feeder('d', { conflicting: true, waited: minutes(31) })],
      train: { ...riding, ci: 'pending' },
    },
    'WAIT',
  ],
  [
    'a failed train does not start another train for waiting PRs',
    { feeders: [feeder('a'), feeder('b'), feeder('c'), feeder('d')], train: { ...riding, ci: 'failure' } },
    'WAIT',
  ],
  ['a train behind main is rebuilt from main', { train: { ...riding, behind: true } }, 'BUILD'],
  [
    'a failed train behind main splits its riders before any rebuild',
    { feeders: [feeder('a'), feeder('b')], train: { ...riding, ci: 'failure', behind: true, riders: ['a', 'b'] } },
    'WAIT',
  ],
  ['a failed one-rider train behind main names its culprit first', { train: { ...riding, ci: 'failure', behind: true } }, 'WAIT'],
  ['a failed train with no riders behind main is rebuilt from main', { train: { ...riding, ci: 'failure', behind: true, riders: [] } }, 'BUILD'],
  ['a train PR without auto-merge gets it', { train: { ...riding, autoMerge: false } }, 'AUTO_MERGE'],
  ['a passed train lands on its own', {}, 'WAIT'],
  ['a passed train lands before a new PR rides', { feeders: [feeder('a'), feeder('b')] }, 'WAIT'],
  ['a cancelled train is rebuilt to run again, not split (#2232)', { train: { ...riding, ci: 'cancelled' } }, 'BUILD'],
  ['a failed train with nothing new waits', { train: { ...riding, ci: 'failure' } }, 'WAIT'],
  [
    'a failed one-rider train with a new PR names its culprit and is not rebuilt with it',
    { feeders: [feeder('a'), feeder('b')], train: { ...riding, ci: 'failure' } },
    'WAIT',
  ],
  [
    'a failed train with several riders and a new PR splits before any rebuild',
    { feeders: [feeder('a'), feeder('b'), feeder('c')], train: { ...riding, ci: 'failure', riders: ['a', 'b'] } },
    'WAIT',
  ],
  ['a failed train with no riders is rebuilt for a new PR', { feeders: [feeder('b')], train: { ...riding, ci: 'failure', riders: [] } }, 'BUILD'],
  ["a failed train with a rider's new commit is rebuilt", { feeders: [feeder('a2')], train: { ...riding, ci: 'failure' } }, 'BUILD'],
  ['a failed train whose rider closed is rebuilt', { feeders: [], train: { ...riding, ci: 'failure' } }, 'BUILD'],
  [
    "a failed train splits its other riders before one rider's new commit rebuilds it",
    { feeders: [feeder('a'), feeder('b2'), feeder('c')], train: { ...riding, ci: 'failure', riders: ['a', 'b', 'c'] } },
    'WAIT',
  ],
  [
    'a failed train whose other riders stay is not rebuilt when one rider closes',
    { feeders: [feeder('a'), feeder('c')], train: { ...riding, ci: 'failure', riders: ['a', 'b', 'c'] } },
    'WAIT',
  ],
  [
    'a failed train is rebuilt once all its riders have left',
    { feeders: [feeder('a2'), feeder('d')], train: { ...riding, ci: 'failure', riders: ['a', 'b'] } },
    'BUILD',
  ],
  [
    'a failed train does not retry a PR the last build left out',
    { feeders: [feeder('a'), feeder('b')], train: { ...riding, ci: 'failure', leftOut: ['b'] } },
    'WAIT',
  ],
  [
    'a failed train with no riders retries a left-out PR once its head moves',
    { feeders: [feeder('b2')], train: { ...riding, ci: 'failure', riders: [], leftOut: ['b'] } },
    'BUILD',
  ],
  [
    'a failed train ignores a PR that conflicts with main',
    { feeders: [feeder('a'), feeder('b', { conflicting: true })], train: { ...riding, ci: 'failure' } },
    'WAIT',
  ],
  ['no train PR waits to build while the runners are full (#2330)', { train: null, runnersFull: true }, 'WAIT'],
  ['a train behind main waits to rebuild while the runners are full (#2330)', { train: { ...riding, behind: true }, runnersFull: true }, 'WAIT'],
  [
    "PRs piling up behind a train don't start another while the runners are full (#2330)",
    { feeders: [feeder('a'), feeder('b'), feeder('c'), feeder('d')], train: { ...riding, ci: 'pending' }, runnersFull: true },
    'WAIT',
  ],
  ['a train PR gets auto-merge while the runners are full', { train: { ...riding, autoMerge: false }, runnersFull: true }, 'AUTO_MERGE'],
])('It follows the design: %s', (_, input, state) => {
  expect(trainState({ ...base, ...input })).toBe(state);
});

const once = async function* once<T>(value: T) {
  yield value;
};

const from = async function* from<T>(...values: T[]) {
  for (const value of values) {
    await new Promise(resolve => {
      setTimeout(resolve, 0);
    });
    yield value;
  }
};

/** The decision function is wired into a machine over async inputs: no train builds one, then a pending and a passed train both wait. */
test('It is a machine over async inputs', async () => {
  const seen: string[] = [];
  const states = trainMachine({
    feeders: once([feeder('a')]),
    train: from<Train | null>(null, { ...riding, ci: 'pending' }, riding),
  });
  for await (const state of states) {
    seen.push(state);
  }
  expect(seen).toEqual(['BUILD', 'WAIT', 'WAIT']);
});
