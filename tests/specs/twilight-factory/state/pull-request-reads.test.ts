/** The cost in GitHub calls of the open pull requests in tf's state (#1139). */
import * as gh from 'twilight-gh';
import { expect, test } from 'vitest';
import { snapshot } from '../../../../packages/twilight-factory/src/state.ts';

/** tf's loop reads the state each time the mod asks, so three open pull requests (#92, #94, #96) must not cost a REST read each (#1139). It runs in-process, since `tf state` only asks the loop (#1225). */
test('tf state reads no open pull request one by one', async () => {
  const session = proxySession('state/fix-ci');
  const github = gh.client('gho_state_reads', { request: { fetch: session.fetch } });
  const { issues } = await snapshot(gitRepo(), { github, repo: 'thekevinscott/twilightfactory' });
  expect(issues.flatMap(({ pullRequests }) => pullRequests).sort()).toEqual([92, 94, 96]);
  const single = session.requests.filter(({ url }) => /\/pulls\/\d+$/.test(new URL(url).pathname));
  expect(single.map(({ url }) => url)).toEqual([]);
});
