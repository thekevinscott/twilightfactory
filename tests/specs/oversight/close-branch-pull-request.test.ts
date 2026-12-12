/** `tf close <issue>` with no pull requests named still closes the open one on the issue's branch (#1624). */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

/**
 * The fixture has PR #92 open from `issue-91`. tf closes the PR, then the issue. The proxy answers in this process, so the CLI runs
 * async: a sync spawn would block its answers.
 */
test.skip('tf close closes the issue and the open pull request from its branch', async () => {
  const fixture = mkdtempSync(path.join(tmpdir(), 'tf-close-branch-'));
  const owner = 'thekevinscott';
  const repo = path.join(fixture, 'api.github.com', 'repos', owner, 'twilightfactory');
  mkdirSync(path.join(repo, 'pulls'), { recursive: true });
  mkdirSync(path.join(repo, 'issues'), { recursive: true });
  writeFileSync(
    path.join(repo, `pulls?head=${owner}:issue-91.json`),
    JSON.stringify([
      {
        number: 92,
        state: 'open',
        draft: false,
        merged_at: null,
        html_url: 'https://github.com/thekevinscott/twilightfactory/pull/92',
        head: { ref: 'issue-91', sha: 'abc' },
      },
    ]),
  );
  writeFileSync(path.join(repo, 'pulls', '92.json'), JSON.stringify({ number: 92, state: 'closed' }));
  writeFileSync(path.join(repo, 'issues', '91.json'), JSON.stringify({ number: 91, state: 'closed' }));
  const { log } = await proxyRequests();
  const env = { ...process.env, ...proxyEnv(fixture, log), GH_TOKEN: 'gho_close' };
  const close = spawn(cli[0], [...cli.slice(1), 'close', '91'], { cwd: gitRepo(), env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  close.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const [status] = await once(close, 'close');
  expect(stderr).toBe('');
  expect(status).toBe(0);
  const patches = requestLog(log)
    .filter(({ method }) => method === 'PATCH')
    .map(({ url }) => new URL(url).pathname);
  expect(patches).toEqual(['/repos/thekevinscott/twilightfactory/pulls/92', '/repos/thekevinscott/twilightfactory/issues/91']);
}, 60_000);
