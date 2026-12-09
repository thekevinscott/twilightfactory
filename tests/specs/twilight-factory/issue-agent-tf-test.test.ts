import { expect, test } from 'vitest';
import { issueAgentPrompt } from '../../../packages/twilight-factory/src/issue-machines.ts';
import { fakeGitHub, type Request, repo } from './implementors/fakes.ts';

// #1704: agents run their specs on GitHub Actions with `tf test`.

const issue = (labels: string[]) =>
  fakeGitHub(({ url }: Request) =>
    new URL(url).pathname.endsWith('/comments')
      ? []
      : { title: 'main is red at abc1234', body: 'tests.yml run 7 on main failed', labels: labels.map(name => ({ name })) },
  ).github;

test("An issue agent's task recommends tf test for specs beyond the red step", async () => {
  const prompt = await issueAgentPrompt(issue(['claim']), repo, 12);
  expect(prompt).toContain('`tf test`');
});
