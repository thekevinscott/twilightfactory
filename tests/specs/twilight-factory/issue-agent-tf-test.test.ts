/** Agents run their specs on GitHub Actions with `tf test`, not on this box, which has run out of memory before (#1704). */
import { expect, test } from 'vitest';
import { issueAgentPrompt } from '../../../packages/twilight-factory/src/issue-machines.ts';
import { fakeGitHub, type Request, repo } from './implementors/fakes.ts';

const issue = (labels: string[]) =>
  fakeGitHub(({ url }: Request) =>
    new URL(url).pathname.endsWith('/comments')
      ? []
      : { title: 'main is red at abc1234', body: 'tests.yml run 7 on main failed', labels: labels.map(name => ({ name })) },
  ).github;

/** The issue agent's task names `tf test` for any spec past its one local red run. */
test("An issue agent's task recommends tf test for specs beyond the red step", async () => {
  const prompt = await issueAgentPrompt(issue(['claim']), repo, 12);
  expect(prompt).toContain('`tf test`');
});
