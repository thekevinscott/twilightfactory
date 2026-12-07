import * as gh from 'twilight-gh';
import { expect, test } from 'vitest';
import { snapshot } from '../../../../packages/twilight-factory/src/state.ts';

// #1139: tf's loop reads the state each time the mod asks. Three open pull requests (#92, #94, #96) must not cost a
// REST read each. In-process, since `tf state` only asks the loop and sends nothing itself (#1225).
test('tf state reads no open pull request one by one', async () => {
  const session = proxySession('state/fix-ci');
  const github = gh.client('gho_state_reads', { request: { fetch: session.fetch } });
  const { issues } = await snapshot(gitRepo(), { github, repo: 'thekevinscott/twilightfactory' });
  expect(issues.flatMap(({ pullRequests }) => pullRequests).sort()).toEqual([92, 94, 96]);
  const single = session.requests.filter(({ url }) => /\/pulls\/\d+$/.test(new URL(url).pathname));
  expect(single.map(({ url }) => url)).toEqual([]);
});
