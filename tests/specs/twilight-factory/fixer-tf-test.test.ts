import { expect, test } from 'vitest';
import { issueAgentPrompt } from '../../../packages/twilight-factory/src/issue-machines.ts';
import { fakeGitHub, type Request, repo } from './implementors/fakes.ts';

// #1704: agents run their specs on GitHub Actions with `tf test`, and the fixer's subagents each test that way.

const issue = (labels: string[]) =>
  fakeGitHub(({ url }: Request) =>
    new URL(url).pathname.endsWith('/comments')
      ? []
      : { title: 'main is red at abc1234', body: 'tests.yml run 7 on main failed', labels: labels.map(name => ({ name })) },
  ).github;

const subagentsUseTfTest = /subagent[^.]*`tf test`/i;

test("The fixer's task on a red issue has its subagents run specs with tf test", async () => {
  const prompt = await issueAgentPrompt(issue(['red', 'claim']), repo, 12);
  expect(prompt).toMatch(subagentsUseTfTest);
});

test("An issue agent's task recommends tf test for specs beyond the red step", async () => {
  const prompt = await issueAgentPrompt(issue(['claim']), repo, 12);
  expect(prompt).toContain('`tf test`');
});
