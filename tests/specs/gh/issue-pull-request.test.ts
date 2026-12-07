import * as gh from 'twilight-gh';
import { expect, test } from 'vitest';

// #1327: the issue view's PR and Diff tabs show the open pull request that closes the issue, whatever its branch.
test('It finds the open pull request that closes the issue on a branch not named issue-N', async () => {
  const session = proxySession('gh/closing-pull-request');
  const github = gh.client('gho_gh', { request: { fetch: session.fetch } });
  const pr = await gh.issuePullRequest(github, 'thekevinbot/sample-repo', 4);
  expect(pr).toMatchObject({ number: 2, title: 'Add subtract', additions: 1, deletions: 0 });
});
