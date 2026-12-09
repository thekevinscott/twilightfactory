import { expect, test } from 'vitest';
import { agentPrompt } from '../../../packages/twilight-factory/src/agent-prompt.ts';
import { issueAgentPrompt } from '../../../packages/twilight-factory/src/issue-machines.ts';
import { fakeGitHub, type Request, repo } from './implementors/fakes.ts';

// #1643: the fixer splits main's failures across parallel subagents.
// #1844: under #1701 its fix merges only once its own run passes in full, so it no longer finishes once its branch fails
// nothing beyond main's last run.
// #1651: each subagent checks its own work with `tf test` on GitHub Actions, never on this box.

const issue = (labels: string[]) =>
  fakeGitHub(({ url }: Request) =>
    new URL(url).pathname.endsWith('/comments')
      ? []
      : { title: 'main is red at abc1234', body: 'tests.yml run 7 on main failed', labels: labels.map(name => ({ name })) },
  ).github;

const run = {
  id: 7,
  status: 'completed',
  conclusion: 'failure',
  created_at: '2026-12-01T00:00:00Z',
  head_sha: 'abc',
  display_title: 'Tests',
  html_url: 'https://github.com/owner/name/actions/runs/7',
};

const runCiPullRequest = () =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/pulls/40')) {
      return {
        number: 40,
        html_url: 'https://github.com/owner/name/pull/40',
        head: { ref: 'issue-12', sha: 'abc' },
        base: { ref: 'main' },
        labels: [{ name: 'run-ci' }],
      };
    }
    if (pathname.endsWith('/comments')) {
      return [];
    }
    if (pathname.endsWith('/actions/workflows/tests.yml/runs')) {
      return { total_count: 1, workflow_runs: [run] };
    }
    if (pathname.endsWith('/actions/runs/7/jobs')) {
      return { total_count: 0, jobs: [] };
    }
    return {};
  }).github;

const splitsAcrossSubagents = /group[^.]*failures[^.]*by cause[^.]*subagent[^.]*at once/i;
const mergesOnlyInFull = /merges only once[^.]*run passes in full/i;
const noPartialProgress = /fails nothing beyond main|partial progress/i;
const subagentsTestOnActions = /subagent[^.]*`tf test`[^.]*never[^.]*local/i;

test("The fixer's task on a red issue splits main's failures across parallel subagents", async () => {
  const prompt = await issueAgentPrompt(issue(['red', 'claim']), repo, 12);
  expect(prompt).toMatch(splitsAcrossSubagents);
  expect(prompt).toMatch(mergesOnlyInFull);
  expect(prompt).not.toMatch(noPartialProgress);
  expect(prompt).toMatch(subagentsTestOnActions);
});

test("The fixer's task on a failed run-ci pull request splits the failures across parallel subagents", async () => {
  const prompt = await agentPrompt(runCiPullRequest(), repo, 'pr', 40);
  expect(prompt).toMatch(splitsAcrossSubagents);
  expect(prompt).toMatch(mergesOnlyInFull);
  expect(prompt).not.toMatch(noPartialProgress);
  expect(prompt).toMatch(subagentsTestOnActions);
});

test('An issue that is not red gets no fixer brief', async () => {
  const prompt = await issueAgentPrompt(issue(['claim']), repo, 12);
  expect(prompt).not.toMatch(splitsAcrossSubagents);
});
