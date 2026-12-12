/**
 * Unit specs for the agent machine, which runs one agent in a worktree until it has delivered (#773). Each case is one row of the machine's README.
 */
import { expect, test } from 'vitest';
import { type AgentInput, type AgentState, agentMachine, agentState } from '../src/index.js';

const seen = '2026-12-01T10:00:00Z';

const complete: AgentInput = {
  stateFile: { state: 'complete', tries: 1, pid: 42, seen },
  alive: false,
  lastChange: seen,
  hasCommits: false,
  delivered: false,
};

/**
 * One case per branch of the design: a finished agent's commits are delivered before a target change restarts it, so no committed work is lost (#1548).
 */
test.skip.each<[string, Partial<AgentInput>, AgentState]>([
  ['no worktree or state file', { stateFile: undefined }, 'CREATE_WORKTREE'],
  ['not started', { stateFile: { state: 'not-started', tries: 0 } }, 'START_AGENT'],
  ['working, agent alive', { stateFile: { state: 'working', tries: 1, pid: 42, seen }, alive: true }, 'WAIT'],
  ['working, agent dead', { stateFile: { state: 'working', tries: 3, pid: 42, seen }, alive: false }, 'START_AGENT'],
  ['working, commits not delivered', { stateFile: { state: 'working', tries: 1, pid: 42, seen }, alive: true, hasCommits: true }, 'WAIT'],
  ['complete, target changed since seen', { lastChange: '2026-12-01T11:00:00Z', hasCommits: true, delivered: true }, 'START_AGENT'],
  ['complete, no commits, its comment posted', { stateFile: { state: 'complete', tries: 1, seen, finished: true } }, 'WAIT'],
  ['complete, no commits, its comment not posted', {}, 'COMMENT'],
  [
    'complete, its comment posted, target changed since seen',
    { stateFile: { state: 'complete', tries: 1, seen, finished: true }, lastChange: '2026-12-01T11:00:00Z' },
    'START_AGENT',
  ],
  ['complete, commits, not delivered', { hasCommits: true }, 'DELIVER'],
  ['complete, commits, delivered', { hasCommits: true, delivered: true }, 'WAIT'],
  ['complete, commits not delivered, target changed since seen', { lastChange: '2026-12-01T11:00:00Z', hasCommits: true }, 'DELIVER'],
  ['complete, no change on the target at all', { lastChange: undefined, hasCommits: true, delivered: true }, 'WAIT'],
])('The agent machine decides: %s', (_, input, state) => {
  expect(agentState({ ...complete, ...input })).toBe(state);
});

/**
 * An issue's agent that finished with commits while a comment landed on the issue starts again before tf delivers them,
 * so the comment reaches an agent before the pull request can merge and close the issue (#2012). A pull request's agent
 * still delivers first (#1548).
 */
test.skip.each<[string, boolean, AgentState]>([
  ['an issue starts its agent again', true, 'START_AGENT'],
  ['a pull request delivers first', false, 'DELIVER'],
])('A target changed before delivery: %s', (_, restartBeforeDelivery, state) => {
  expect(agentState({ ...complete, lastChange: '2026-12-01T11:00:00Z', hasCommits: true, restartBeforeDelivery })).toBe(state);
});

const from = async function* from<T>(...values: T[]) {
  for (const value of values) {
    await Promise.resolve();
    yield value;
  }
};

/** The machine reacts to its inputs over time: when the agent's process dies mid-run, it starts the agent again with no stored record. */
test.skip('The agent machine follows its inputs: the agent dying starts it again', async () => {
  const states = agentMachine({
    stateFile: from<AgentInput['stateFile']>({ state: 'working', tries: 1, pid: 42, seen }),
    alive: (async function* alive() {
      yield true;
      await new Promise(resolve => {
        setTimeout(resolve, 0);
      });
      yield false;
    })(),
    lastChange: from<string | undefined>(seen),
    hasCommits: from(false),
    delivered: from(false),
  });
  const emitted: AgentState[] = [];
  for await (const state of states) {
    emitted.push(state);
  }
  expect(emitted).toEqual(['WAIT', 'START_AGENT']);
});
