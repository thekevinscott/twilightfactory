/**
 * A scheduled agent's agent.json can name the model its subagent runs on, whatever model the other agents use (#1925).
 * The review agent uses it to run on Opus.
 */
import { expect, test } from 'vitest';
import { journalRequests, requestAgent } from '../../../../packages/twilight-factory/src/agent-requests.ts';
import { scheduledStep } from '../../../../packages/twilight-factory/src/scheduled-agents.ts';
import { checkout, fakeGitHub, repo } from './fakes.ts';

const NOW = Date.parse('2026-12-07T04:00:00Z');
const REVIEW = { name: 'review', cron: '0 4 * * *', label: 'review', model: 'claude-opus-5-5' };

/** The model from agent.json reaches the request that starts the agent's run. */
test("A scheduled agent's run is launched with the model its agent.json names", async () => {
  const { cwd } = checkout();
  const launched: { name: string; model: string | undefined }[] = [];
  const context = {
    github: fakeGitHub(({ url }) => (new URL(url).pathname.endsWith('/pulls') ? [] : {})).github,
    repo,
    cwd,
    pullRequests: { branch: async () => [], refresh: () => undefined },
    launch: (name: string, model?: string) => async () => {
      launched.push({ name, model });
    },
    failing: async () => false,
  };
  await scheduledStep(context, REVIEW, NOW);
  expect(await scheduledStep(context, REVIEW, NOW)).toBe('AGENT');
  expect(launched).toEqual([{ name: 'review', model: 'claude-opus-5-5' }]);
});

/** The start request tf sends the mod keeps the model, so the mod launches the subagent on it. */
test("The start request carries the agent's model to the mod", async () => {
  const lines: string[] = [];
  await requestAgent(
    journalRequests(line => {
      lines.push(line);
    }),
    { kind: 'agent', name: 'review', model: 'claude-opus-5-5' },
    0,
  )('/dir', '/dir/state.json', undefined);
  expect(JSON.parse(lines[0]?.replace(/^agent: start /, '') ?? '{}')).toMatchObject({ kind: 'agent', name: 'review', model: 'claude-opus-5-5' });
});
