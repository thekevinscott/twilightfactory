import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { expect, test } from 'vitest';
import { snapshot } from '../../../../packages/twilight-factory/src/state.ts';

const repo = 'thekevinscott/twilightfactory';

// #1640: the pane read every issue as delivering while each had an open pull request that closes it. The pane's
// state is answered from what tf's loop last read (#1391); once the open pull request list changed after the loop's
// own state build, the pull requests that close each issue were not among those reads.
test('An issue with an open pull request that closes it shows that pull request in the pane, after the open list changes', async () => {
  const session = proxySession('state/fix-ci');
  let opened = false;
  const fetch: typeof session.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (opened && url.pathname.endsWith('/pulls') && url.searchParams.get('state') === 'open') {
      const headers = Object.fromEntries(Object.entries(init?.headers ?? {}).filter(([name]) => name !== 'if-none-match'));
      const listed = (await (await session.fetch(input, { ...init, headers })).json()) as object[];
      const added = { ...listed[0], number: 98, title: 'Add a thing', body: '', node_id: 'PR_node98', head: { ref: 'issue-97', sha: 'sha98' } };
      return Response.json([added, ...listed]) as Awaited<ReturnType<typeof session.fetch>>;
    }
    return session.fetch(input, init);
  };
  const cwd = gitRepo();
  const dir = path.join(cwd, '.worktrees/issue-91');
  execFileSync('git', ['worktree', 'add', '-q', dir, '-b', 'issue-91', 'origin/main'], { cwd, stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', 'commit', '-q', '--allow-empty', '-m', 'fix'], { cwd: dir, stdio: 'ignore' });
  mkdirSync(path.join(dir, '.state/agent'), { recursive: true });
  writeFileSync(path.join(dir, '.state/agent/agent.json'), JSON.stringify({ state: 'complete', tries: 1 }));

  const token = 'gho_held_pull_requests';
  const loop = gh.client(token, { request: { fetch } }, { paced: false });
  await snapshot(cwd, { github: loop, repo });
  // Another of the loop's reads sees a new pull request before the loop builds the state again.
  opened = true;
  await gh.openPullRequestNumbers(loop, repo);

  const held = gh.client(token, { request: { fetch } }, { paced: false, held: true });
  const { issues } = await snapshot(cwd, { github: held, repo });
  const row = issues.find(({ number }) => number === 91);
  expect(row?.pullRequests).toEqual([92]);
});
