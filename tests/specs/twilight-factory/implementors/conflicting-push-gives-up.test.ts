import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { agentStep } from '../../../../packages/twilight-factory/src/implementors/agent.ts';
import { PULL_REQUEST_STATE_FILE, pullRequestAgent } from '../../../../packages/twilight-factory/src/implementors/pull-request.ts';
import { checkout, fakeGitHub, git, repo } from './fakes.ts';

// #1042: an agent that can't resolve the conflict on push was restarted on every DELIVER, with no cap.

const pr = { number: 40, nodeId: 'PR_40', draft: false, head: 'issue-12' };

const commitFile = (dir: string, file: string, text: string, message: string) => {
  writeFileSync(path.join(dir, file), text);
  git(dir, 'add', file);
  git(dir, 'commit', '-q', '-m', message);
};

const conflicting = (tries: number) => {
  const { cwd, origin } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12', 'main');
  git(dir, 'config', 'user.name', 'tf');
  git(dir, 'config', 'user.email', 'tf@example.com');
  commitFile(dir, 'tab.ts', 'keep the tab\n', 'Keep a tab picked');
  git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/issue-12');
  const other = path.join(cwd, 'other');
  git(cwd, 'clone', '-q', '-b', 'issue-12', origin, other);
  commitFile(other, 'tab.ts', 'theirs\n', 'Their change');
  git(other, 'push', '-q', 'origin', 'issue-12');
  commitFile(dir, 'tab.ts', 'mine\n', 'My change');
  const stateFile = path.join(dir, PULL_REQUEST_STATE_FILE);
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries }));
  return { cwd, stateFile };
};

// Comments posted on the target, read back on the next GET.
const commentingGitHub = () => {
  const posted: string[] = [];
  const { github } = fakeGitHub(({ method, url, body }) => {
    if (!url.includes('/comments')) { return {}; }
    if (method === 'POST') { posted.push(String(body?.body)); return {}; }
    return posted.map(text => ({ body: text }));
  });
  return { github, posted };
};

test('After three tries on a conflicting push, tf stops restarting the agent and asks Kevin once', async () => {
  const { cwd, stateFile } = conflicting(3);
  const { github, posted } = commentingGitHub();
  const launched: string[] = [];
  const target = pullRequestAgent({ github, repo, cwd, pr, launch: async worktree => { launched.push(worktree); } });
  expect(await agentStep(target, { labels: [], lastChange: undefined })).toBe('DELIVER');
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toEqual({ state: 'complete', tries: 3 });
  expect(await agentStep(target, { labels: [], lastChange: undefined })).toBe('DELIVER');
  expect(launched).toEqual([]);
  expect(posted).toHaveLength(1);
  expect(posted[0]).toContain('<!-- tf:asked -->');
});
