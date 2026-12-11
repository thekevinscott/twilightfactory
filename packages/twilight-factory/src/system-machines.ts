import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as gh from 'twilight-gh';
import { type Feeder, type Train, trainState } from 'twilight-train-machine';
import { agentTable } from './agent-table.js';
import { git } from './implementors/action.js';
import { mermaidLines } from './machine-diagrams.js';
import { leftOutHeads } from './train.js';
import { TRAIN_BRANCH } from './train-refs.js';

// The system tab's state diagrams (#2534): the system and train machines as their READMEs draw them, each with the
// state it is in now, and how many issues, pull requests and agents are in each of their states.

export interface SystemMachine {
  name: string;
  diagram?: string;
  current?: string;
}

export type Counts = Record<string, Record<string, number>>;

// A machine's README ships beside its dist, so an installed tf draws the same diagram as this checkout.
const readme = async (name: string) => {
  const entry = fileURLToPath(import.meta.resolve(`twilight-${name}-machine`));
  return readFile(path.join(path.dirname(entry), '..', 'README.md'), 'utf8');
};

// The README's flowchart, which the review site draws with mermaid as it does every machine (#2713).
const graph = (name: string, current: string | undefined): Promise<SystemMachine> =>
  readme(name).then(
    text => {
      const lines = mermaidLines(text);
      return { name, ...(lines.length > 0 ? { diagram: lines.join('\n') } : {}), ...(current ? { current } : {}) };
    },
    () => ({ name }),
  );

export interface TrainRead {
  feeders: { pull: gh.OpenPull; conflicting: boolean }[];
  train?: { pull: gh.OpenPull; run: 'none' | 'running' | 'passed' | 'failed' | 'cancelled'; conflicting: boolean; riders: string[]; leftOut: string[] };
  runnersFull: boolean;
}

export interface LaneRead {
  open: gh.OpenPull;
  run: NonNullable<TrainRead['train']>['run'];
  found: gh.Run | null;
  members: number[];
}

// What the train machine reads, from the lanes as the tab read them (#2534).
export const trainRead = (ran: LaneRead[], feeders: gh.OpenPull[], details: Map<number, { conflicted: boolean; body: string }>): TrainRead => {
  const conflicting = (number: number) => details.get(number)?.conflicted ?? false;
  const regular = ran.find(({ open }) => open.head === TRAIN_BRANCH);
  const train = regular && {
    pull: regular.open,
    run: regular.run,
    conflicting: conflicting(regular.open.number),
    riders: feeders.filter(({ number }) => regular.members.includes(number)).map(({ headSha }) => headSha),
    leftOut: leftOutHeads(details.get(regular.open.number)?.body ?? ''),
  };
  return {
    feeders: feeders.map(pull => ({ pull, conflicting: conflicting(pull.number) })),
    ...(train ? { train } : {}),
    runnersFull: ran.some(({ found }) => found !== null && gh.waitingForRunner(found)),
  };
};

const CI = { none: 'pending', running: 'pending', passed: 'success', failed: 'failure', cancelled: 'cancelled' } as const;

const waited = (cwd: string, sha: string) =>
  git(cwd, 'log', '-1', '--format=%ct', sha).then(
    seconds => Date.now() - Number(seconds) * 1000,
    () => 0,
  );

// The train machine's state from what the tab already read, as the train tick decides it: open pull requests only, so
// none is on main yet.
const trainNow = async (cwd: string, { feeders, train, runnersFull }: TrainRead) => {
  const input: Feeder[] = await Promise.all(
    feeders.map(async ({ pull, conflicting }) => ({ head: pull.headSha, merged: false, conflicting, waited: await waited(cwd, pull.headSha) })),
  );
  const open: Train | null = train
    ? { ci: CI[train.run], conflicting: train.conflicting, autoMerge: train.pull.autoMerge, riders: train.riders, leftOut: train.leftOut }
    : null;
  return trainState({ feeders: input, train: open, runnersFull });
};

export const systemMachines = (cwd: string, system: string | undefined, train: TrainRead): Promise<SystemMachine[]> =>
  trainNow(cwd, train).then(now => Promise.all([graph('system', system), graph('train', now)]));

const tally = (states: string[]) => {
  const counted: Record<string, number> = {};
  for (const state of states) {
    counted[state] = (counted[state] ?? 0) + 1;
  }
  return counted;
};

// Agents by the state their file under .state/ names (packages/state-machines/agent/README.md).
const agentStates = (cwd: string) =>
  agentTable(cwd)
    .then(({ rows }) => rows())
    .then(
      rows => rows.map(({ state }) => state ?? 'starting'),
      () => [],
    );

export const systemCounts = async (cwd: string, pullRequests: string[], issues: () => Promise<string[]>): Promise<Counts> => {
  const [issueStates, agents] = await Promise.all([issues().catch(() => []), agentStates(cwd)]);
  return { issues: tally(issueStates), 'pull requests': tally(pullRequests), agents: tally(agents) };
};
