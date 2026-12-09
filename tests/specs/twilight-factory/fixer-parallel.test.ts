import { expect, test } from 'vitest';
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

test('An issue that is not red gets no fixer brief', async () => {
  const prompt = await issueAgentPrompt(issue(['claim']), repo, 12);
  expect(prompt).not.toMatch(splitsAcrossSubagents);
});
