/**
 * An agent's commits made after its PR closed unmerged, never pushed, outlive the rejection of the PR's commits (#1518).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { agentImplementor } from '../../../../packages/twilight-factory/src/implementors/agent.ts';
import { issueAgent } from '../../../../packages/twilight-factory/src/implementors/issue.ts';
import { checkout, commitChange, fakeGitHub, git, repo } from './fakes.ts';

const github = (rejectedSha: string) =>
  fakeGitHub(({ url }) => {
    if (new URL(url).pathname.endsWith('/pulls')) {
      return [{ number: 40, head: { ref: 'issue-12', sha: rejectedSha }, merged_at: null, state: 'closed', draft: false, html_url: '' }];
    }
    return {};
  });

const subjects = (dir: string) => git(dir, 'log', '--format=%s', 'origin/main..HEAD').split('\n').filter(Boolean);

/** Resetting a rejected branch used to drop every commit on it, including new work that was never pushed. Only the rejected commits leave the branch. */
test('A branch keeps its undelivered commits through DELIVER and START_AGENT after its PR closed and its remote branch went', async () => {
  const { cwd } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  commitChange(dir, '-m', 'Fix the thing the wrong way');
  const rejected = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'push', '-q', 'origin', 'issue-12');
  git(dir, 'push', '-q', 'origin', '--delete', 'issue-12');
  git(dir, 'fetch', '-q', '--prune', 'origin');
  commitChange(dir, '-m', 'Fix the thing the right way');
  const stateFile = path.join(dir, '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries: 3 }));
  const target = issueAgent({
    github: github(rejected).github,
    repo,
    cwd,
    issue: { number: 12, title: 't', labels: ['claim'] },
    launch: async () => undefined,
  });

  await target.deliver(dir);
  expect(subjects(dir)).toEqual(['Fix the thing the right way']);

  await agentImplementor(target).START_AGENT();
  expect(subjects(dir)).toEqual(['Fix the thing the right way']);
});
