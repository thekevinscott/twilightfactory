/**
 * `tf run` closes duplicate pull requests for one issue (#611). The Claude Code mod runs the issue agents but not this, so the loop does it for every issue worktree.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const closes =
  (number: number) =>
  ({ method, url, body }: { method: string; url: string; body: string }) =>
    method === 'PATCH' && url.endsWith(`/pulls/${number}`) && JSON.parse(body).state === 'closed';

/** Open PRs #95 and #97 both close #91, and so does draft #93. tf closes the older #95 with a comment naming #97, and leaves #97 and the draft alone. */
test.skip('When two open pull requests fix an issue with a worktree, tf run closes the older one and says which it keeps', async () => {
  const requests = await proxyRequests();
  const cwd = gitRepo();
  execFileSync('git', ['worktree', 'add', '-q', '.worktrees/issue-91', '-b', 'issue-91', 'origin/main'], { cwd });
  const env = {
    ...process.env,
    ...proxyEnv('issue-agent/duplicate', requests.log),
    GH_TOKEN: 'gho_run_superseded',
    TF_REFRESH_MS: '200',
    XDG_RUNTIME_DIR: runtimeDir(),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  await requests.next(closes(95));
  const comment = requestLog(requests.log).find(({ method, url }) => method === 'POST' && url.endsWith('/issues/95/comments'));
  expect(JSON.parse(comment?.body ?? '{}').body).toContain('#97');
  expect(requestLog(requests.log).filter(request => closes(97)(request) || closes(93)(request))).toEqual([]);
}, 45_000);
