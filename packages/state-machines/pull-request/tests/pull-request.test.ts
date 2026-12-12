/** Unit specs for the pull-request machine, which runs one open pull request: auto-merge, conflicts, new comments and failed trains (#775). */
import { expect, test } from 'vitest';
import { type PullRequestInput, pullRequestMachine, pullRequestState } from '../src/index.js';

const quiet: PullRequestInput = {
  agentWorking: false,
  autoMerge: true,
  conflicted: false,
  newComments: false,
  culprit: false,
  stuck: false,
  issueAgentWorking: false,
};

/**
 * One case per branch of the design. Auto-merge goes off before an agent works, so a half-done fix never lands, and a train feeder keeps it off since the train lands it.
 */
test.skip.each<[string, Partial<PullRequestInput>, string]>([
  ['auto-merge is off', { autoMerge: false }, 'SET_TO_AUTOMERGE'],
  ['it has merge conflicts and auto-merge is on', { conflicted: true }, 'DISABLE_AUTOMERGE'],
  ['it has new comments since tf last acted on it and auto-merge is on', { newComments: true }, 'DISABLE_AUTOMERGE'],
  ['it has merge conflicts and auto-merge is off', { autoMerge: false, conflicted: true }, 'AGENT'],
  ['it has new comments since tf last acted on it and auto-merge is off', { autoMerge: false, newComments: true }, 'AGENT'],
  ['a fix train named it the culprit since tf last acted on it, and auto-merge is on', { culprit: true }, 'DISABLE_AUTOMERGE'],
  ['a fix train named it the culprit since tf last acted on it, and auto-merge is off', { autoMerge: false, culprit: true }, 'AGENT'],
  ["it is the culprit while its issue's agent works in its worktree", { issueAgentWorking: true, autoMerge: false, culprit: true }, 'WAIT'],
  ['auto-merge is on, no conflict, no new comments', {}, 'WAIT'],
  ['an agent is working and auto-merge is on', { agentWorking: true }, 'DISABLE_AUTOMERGE'],
  [
    'an agent is working and auto-merge is on, even with a conflict and new comments',
    { agentWorking: true, conflicted: true, newComments: true },
    'DISABLE_AUTOMERGE',
  ],
  ['an agent is working and auto-merge is off', { agentWorking: true, autoMerge: false }, 'AGENT'],
  ['GitHub has blocked it for minutes with auto-merge on and its required checks passing', { stuck: true }, 'STUCK'],
  ['it is stuck and has new comments', { stuck: true, newComments: true }, 'DISABLE_AUTOMERGE'],
  ['it is stuck and an agent is working', { stuck: true, agentWorking: true }, 'DISABLE_AUTOMERGE'],
  ["its issue's agent works in its worktree and auto-merge is off", { issueAgentWorking: true, autoMerge: false }, 'WAIT'],
  [
    "its issue's agent works in its worktree and it has merge conflicts and new comments",
    { issueAgentWorking: true, autoMerge: false, conflicted: true, newComments: true },
    'WAIT',
  ],
  ["its issue's agent works in its worktree and auto-merge is on", { issueAgentWorking: true }, 'DISABLE_AUTOMERGE'],
  ['it is a feeder under merge = train and auto-merge is off', { feeder: true, autoMerge: false }, 'WAIT'],
  ['it is a feeder under merge = train, blocked for minutes for lacking the train check', { feeder: true, autoMerge: false, stuck: true }, 'WAIT'],
  ['it is a feeder under merge = train with merge conflicts', { feeder: true, autoMerge: false, conflicted: true }, 'AGENT'],
  ['it is a feeder under merge = train with new comments and auto-merge on', { feeder: true, newComments: true }, 'DISABLE_AUTOMERGE'],
  ['it is the train or a fix train with merge conflicts and auto-merge on', { train: true, conflicted: true }, 'WAIT'],
  ['it is the train or a fix train with merge conflicts and new comments', { train: true, autoMerge: false, conflicted: true, newComments: true }, 'WAIT'],
  ['it is the train or a fix train blocked for minutes', { train: true, stuck: true }, 'WAIT'],
  ['it is the train or a fix train while an agent works on it', { train: true, agentWorking: true }, 'WAIT'],
  ['it merged or closed while its agent works', { closed: true, agentWorking: true, autoMerge: false }, 'STOP_AGENT'],
  ['it merged or closed while its agent works, with auto-merge still on', { closed: true, agentWorking: true }, 'STOP_AGENT'],
  ['it merged or closed with no agent working', { closed: true, autoMerge: false, newComments: true }, 'WAIT'],
])('The pull request machine: %s', (_, input, state) => {
  expect(pullRequestState({ ...quiet, ...input })).toBe(state);
});

const from = async function* from<T>(...values: T[]) {
  for (const value of values) {
    await Promise.resolve();
    yield value;
  }
};

const collect = async <T>(states: AsyncIterable<T>) => {
  const seen: T[] = [];
  for await (const state of states) {
    seen.push(state);
  }
  return seen;
};

/** A new comment first turns auto-merge off and only then starts the agent, so the pull request can't merge under it (#1198). */
test.skip('The pull request machine follows its inputs: a new comment turns auto-merge off, then enters the agent machine (#1198)', async () => {
  const machine = pullRequestMachine({
    agentWorking: from(false),
    conflicted: from(false),
    culprit: from(false),
    stuck: from(false),
    issueAgentWorking: from(false),
    newComments: from(false, true),
    autoMerge: from(true, true, false),
  });
  expect(await collect(machine)).toEqual(['WAIT', 'DISABLE_AUTOMERGE', 'AGENT']);
});

/** Auto-merge comes back on once the agent stops working, so the pull request lands without a hand from Kevin. */
test.skip('The pull request machine follows its inputs: auto-merge goes off while an agent works and back on after', async () => {
  const machine = pullRequestMachine({
    autoMerge: from(true),
    conflicted: from(false),
    newComments: from(false),
    culprit: from(false),
    stuck: from(false),
    issueAgentWorking: from(false),
    agentWorking: from(false, true, false),
  });
  expect(await collect(machine)).toEqual(['WAIT', 'DISABLE_AUTOMERGE', 'WAIT']);
});
