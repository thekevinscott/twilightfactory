/** Unit specs for the issue machine, which takes one issue from claim to a pull request (#774). Each case is one row of the machine's README. */
import { expect, test } from 'vitest';
import { type IssueInput, issueMachine, issueState } from '../src/index.js';

const open: IssueInput = {
  issue: 'open',
  labels: [],
  subIssues: { total: 0, open: 0 },
  worktree: false,
  agentState: undefined,
  autoPickup: false,
  blocked: false,
  pullRequestAgentWorking: false,
};

/**
 * One case per branch of the design. Icebox and blocked issues always wait, and an issue never starts its agent while its pull request's agent works in the same worktree.
 */
test.skip.each<[string, Partial<IssueInput>, string]>([
  ['closed, its agent is working', { issue: 'closed', worktree: true, agentState: 'working' }, 'STOP_AGENT'],
  ['closed, its agent is complete', { issue: 'closed', worktree: true, agentState: 'complete' }, 'CLEANUP'],
  ['closed, its agent was stopped', { issue: 'closed', worktree: true, agentState: 'stopped' }, 'CLEANUP'],
  ['closed, a worktree with no agent.json', { issue: 'closed', worktree: true }, 'CLEANUP'],
  ['closed, no worktree', { issue: 'closed', labels: ['claim'] }, 'WAIT'],
  ['an epic with open sub-issues', { subIssues: { total: 3, open: 1 }, labels: ['claim'] }, 'WAIT'],
  ['an epic with every sub-issue closed', { subIssues: { total: 3, open: 0 } }, 'CLOSE'],
  ['open, not labeled claim', { labels: ['red'] }, 'WAIT'],
  ['open, labeled claim', { labels: ['red', 'claim'] }, 'AGENT'],
  ['open, not labeled claim, auto-pickup on', { labels: ['red'], autoPickup: true }, 'AGENT'],
  ['open, labeled icebox, auto-pickup on', { labels: ['icebox'], autoPickup: true }, 'WAIT'],
  ['open, labeled icebox and claim', { labels: ['icebox', 'claim'] }, 'WAIT'],
  ['open, labeled icebox and claim, auto-pickup on', { labels: ['icebox', 'claim'], autoPickup: true }, 'WAIT'],
  ['open, blocked by an open issue, labeled claim', { labels: ['claim'], blocked: true }, 'WAIT'],
  ['open, blocked by an open issue, auto-pickup on', { blocked: true, autoPickup: true }, 'WAIT'],
  ['open, blocked by an open issue, its agent is working', { labels: ['claim'], blocked: true, worktree: true, agentState: 'working' }, 'STOP_AGENT'],
  ['open, labeled icebox, its agent is working', { labels: ['claim', 'icebox'], worktree: true, agentState: 'working' }, 'STOP_AGENT'],
  ['open, blocked by an open issue, its agent was stopped', { labels: ['claim'], blocked: true, worktree: true, agentState: 'stopped' }, 'WAIT'],
  ['open, labeled complete, auto-pickup on', { labels: ['complete'], autoPickup: true }, 'AGENT'],
  ['closed, blocked, its agent is working', { issue: 'closed', blocked: true, worktree: true, agentState: 'working' }, 'STOP_AGENT'],
  ['closed, no worktree, auto-pickup on', { issue: 'closed', autoPickup: true }, 'WAIT'],
  ['an epic with open sub-issues, auto-pickup on', { subIssues: { total: 3, open: 1 }, autoPickup: true }, 'WAIT'],
  [
    "open, labeled claim, a new comment while its pull request's agent works in its worktree",
    { labels: ['claim'], worktree: true, agentState: 'complete', pullRequestAgentWorking: true },
    'WAIT',
  ],
  ["open, auto-pickup on, its pull request's agent works in its worktree", { worktree: true, autoPickup: true, pullRequestAgentWorking: true }, 'WAIT'],
  [
    "closed, its own agent is working, its pull request's agent too",
    { issue: 'closed', worktree: true, agentState: 'working', pullRequestAgentWorking: true },
    'STOP_AGENT',
  ],
])('It is the state the design reaches: %s', (_, input, state) => {
  expect(issueState({ ...open, ...input })).toBe(state);
});

const from = async function* from<T>(...values: T[]) {
  for (const value of values) {
    await Promise.resolve();
    yield value;
  }
};

// Closes only once every other input has yielded, so the open state runs first.
const closing = async function* closing(): AsyncGenerator<IssueInput['issue']> {
  yield 'open';
  await new Promise(resolve => {
    setTimeout(resolve, 10);
  });
  yield 'closed';
};

const collect = async <T>(states: AsyncIterable<T>) => {
  const seen: T[] = [];
  for await (const state of states) {
    seen.push(state);
  }
  return seen;
};

/** Closing an issue while its agent works stops that agent, so tf doesn't spend a run on work nobody wants. */
test.skip('The issue machine follows its inputs: closing a claimed issue stops its agent', async () => {
  const states = issueMachine({
    issue: closing(),
    labels: from<IssueInput['labels']>(['claim']),
    subIssues: from(open.subIssues),
    worktree: from(true),
    agentState: from<IssueInput['agentState']>('working'),
    autoPickup: from(false),
    blocked: from(false),
    pullRequestAgentWorking: from(false),
  });
  expect(await collect(states)).toEqual(['AGENT', 'STOP_AGENT']);
});
