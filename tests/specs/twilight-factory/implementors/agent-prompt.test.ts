import { expect, test } from 'vitest';
import { agentPrompt } from '../../../../packages/twilight-factory/src/agent-prompt.ts';
import { fakeGitHub, type Request, repo } from './fakes.ts';

// #817: the mod builds a start request's prompt from its kind and number, as `tf prompt <kind> <number>`.

const github = () =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/issues/12')) {
      return { title: 'Fix the thing', body: 'The widget breaks.' };
    }
    if (pathname.endsWith('/pulls/40')) {
      return { number: 40, html_url: 'https://github.com/owner/name/pull/40', head: { ref: 'fix-thing' }, base: { ref: 'main' } };
    }
    if (pathname.endsWith('/comments')) {
      return [{ body: 'A long thread', created_at: '2026-12-01T00:00:00Z', user: { type: 'User' } }];
    }
    return {};
  });

test("An issue's prompt carries the issue and its comments", async () => {
  const prompt = await agentPrompt(github().github, repo, 'issue', 12);
  expect(prompt).toContain('Work on issue #12: Fix the thing');
  expect(prompt).toContain('The widget breaks.');
  expect(prompt).toContain('A long thread');
});

test("A pull request's prompt names its branches and carries its comments", async () => {
  const prompt = await agentPrompt(github().github, repo, 'pr', 40);
  expect(prompt).toContain('You work on pull request #40 (https://github.com/owner/name/pull/40)');
  expect(prompt).toContain('`fix-thing`');
  expect(prompt).toContain('A long thread');
});
