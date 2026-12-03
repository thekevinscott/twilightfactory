import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

interface Request { method: string; url: string; body: string }

const isComment = ({ method, url }: Request) => method === 'POST' && url.endsWith('/issues/91/comments');
const isAgent = ({ url, body }: Request) => url.includes('/v1/messages') && body.includes('Work on issue #91');
const isLookup = ({ body }: Request) => body.includes('FixPullRequests');

// #91 is labeled icebox, has a worktree with no agent at work, and no PR fixes it (#750).
test('It starts no follow-up agent on an iceboxed issue', async ({ terminal }) => {
  const requests = await proxyRequests();
  const cwd = gitRepo();
  execFileSync('git', ['worktree', 'add', '-q', '.worktrees/issue-91', '-b', 'issue-91', 'origin/main'], { cwd });
  startClaude(terminal, { mod, env: { ...proxyEnv('tf-mod/follow-up-icebox', requests.log), GH_TOKEN: 'gho_mod', TF_REFRESH_MS: '500' }, cols: 160, cwd });
  // A started agent stops the lookups, so a comment ends the wait too.
  await vi.waitFor(() => {
    const log = requestLog(requests.log);
    if (log.filter(isLookup).length < 3 && !log.some(isComment)) { throw new Error('too few refreshes'); }
  }, { timeout: 30_000 });
  expect(requestLog(requests.log).filter(isComment)).toEqual([]);
  expect(requestLog(requests.log).filter(isAgent)).toEqual([]);
}, 60_000);
