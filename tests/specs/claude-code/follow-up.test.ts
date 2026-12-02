import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

interface Request { method: string; url: string; body: string }

const isComment = (marker: string) => ({ method, url, body }: Request) =>
  method === 'POST' && url.endsWith('/issues/91/comments') && body.includes(marker);
const isAgent = ({ url, body }: Request) => url.includes('/v1/messages') && body.includes('Work on issue #91');

// An issue worktree left with no agent at work, as tf's own agents leave theirs, in a clone the fixture answers for.
const startWithWorktree = async (terminal: Parameters<typeof startClaude>[0], fixture: string) => {
  const requests = await proxyRequests();
  const cwd = gitRepo();
  execFileSync('git', ['worktree', 'add', '-q', '.worktrees/issue-91', '-b', 'issue-91', 'origin/main'], { cwd });
  startClaude(terminal, { mod, env: { ...proxyEnv(fixture, requests.log), GH_TOKEN: 'gho_mod', TF_REFRESH_MS: '500' }, cols: 160, cwd });
  return requests;
};

// No PR fixes #91 and no comment of tf's counts an agent there yet.
test('It starts a new agent in an issue worktree with no agent at work, and counts it on the issue', async ({ terminal }) => {
  const requests = await startWithWorktree(terminal, 'tf-mod/follow-up');
  const resume = await requests.next(isComment('<!-- tf:resumed -->'));
  expect(JSON.parse(resume.body).body).toContain('(1 of 3)');
  const { body } = await requests.next(isAgent);
  expect(body).toContain('https://github.com/thekevinscott/twilightfactory/issues/91');
  expect(body).toContain('take over in its worktree');
  expect(body).toContain('No open pull request fixes #91');
}, 60_000);

// tf's comments on #91 already count three new agents, and still no PR fixes it.
test('After three new agents without a green PR, it hands the issue to Kevin and starts no more', async ({ terminal }) => {
  const requests = await startWithWorktree(terminal, 'tf-mod/follow-up-cap');
  const ask = await requests.next(isComment('<!-- tf:asked -->'));
  expect(JSON.parse(ask.body).body).toContain('Kevin, this needs you');
  const isLookup = ({ body }: Request) => body.includes('FixPullRequests');
  const lookups = requestLog(requests.log).filter(isLookup).length;
  await vi.waitFor(() => {
    if (requestLog(requests.log).filter(isLookup).length < lookups + 3) { throw new Error('too few refreshes'); }
  }, { timeout: 20_000 });
  expect(requestLog(requests.log).filter(isAgent)).toEqual([]);
  expect(requestLog(requests.log).filter(isComment('<!-- tf:resumed -->'))).toEqual([]);
  expect(requestLog(requests.log).filter(isComment('<!-- tf:asked -->'))).toHaveLength(1);
}, 60_000);
