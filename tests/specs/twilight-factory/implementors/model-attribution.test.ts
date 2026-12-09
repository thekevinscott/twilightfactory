/**
 * The model behind each commit, pull request and issue can be read back from git and GitHub alone (#1359).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { issueAgent } from '../../../../packages/twilight-factory/src/implementors/issue.ts';
import { checkout, commitChange, fakeGitHub, git, repo } from './fakes.ts';

const root = fileURLToPath(new URL('../../../../', import.meta.url));

/** The trailer goes in every commit, so git log alone says which model wrote a change. */
test('The tf-worker brief asks for a Model trailer on every commit', () => {
  const brief = readFileSync(`${root}packages/twilight-factory/mod/worker/tf-worker.md`, 'utf8');
  expect(brief).toContain('`Model: <provider>/<model id>`');
});

/** Issues the orchestrator files carry the model too, so an issue's author can be traced like a commit's. */
test('The orchestrator ends every issue it files with a Model line', () => {
  const prompt = readFileSync(`${root}packages/twilight-factory/mod/hooks/prompts.ts`, 'utf8');
  expect(prompt).toContain('`Model: <provider>/<model id>`');
});

/** tf lists each model from the commit trailers once, in first-seen order, so the PR shows who wrote it without opening each commit. */
test("The issue's PR body names the models from its commits' Model trailers", async () => {
  const { cwd } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12');
  commitChange(dir, '-m', 'Spec the thing', '-m', 'The thing returns early.\n\nModel: anthropic/claude-opus-5-5');
  commitChange(dir, '-m', 'Fix the thing', '-m', 'Model: anthropic/claude-sonnet-5');
  commitChange(dir, '-m', 'Tidy the thing', '-m', 'Model: anthropic/claude-opus-5-5');
  const github = fakeGitHub(({ url, body }) => {
    if (!url.endsWith('/graphql')) {
      return new URL(url).pathname.endsWith('/pulls') ? [] : {};
    }
    const query = String(body?.query);
    if (query.includes('RepositoryId')) {
      return { data: { repository: { id: 'R_1' } } };
    }
    return { data: { createPullRequest: { pullRequest: { url: 'https://github.com/owner/name/pull/40' } } } };
  });
  const target = issueAgent({ github: github.github, repo, cwd, issue: { number: 12, title: 't', labels: ['claim'] }, launch: async () => undefined });
  await target.deliver(dir);
  const created = github.requests.map(({ body }) => (body?.variables as { input?: { body?: string } } | undefined)?.input?.body).find(Boolean);
  expect(created).toMatch(/^Model: anthropic\/claude-opus-5-5, anthropic\/claude-sonnet-5$/m);
});
