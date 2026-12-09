/**
 * Every agent checks its change against Kevin's decisions and writes that check into its hand-back (#1243). These specs hold the prompt that asks for it.
 */
import { expect, test } from 'vitest';
import { agentPrompt } from '../../../../packages/twilight-factory/src/agent-prompt.ts';
import { fakeGitHub, type Request, repo } from './fakes.ts';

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
      return [];
    }
    return {};
  });

/** An issue's agent writes its Decisions in the first commit body too, since tf opens the PR body with it. An override of Kevin's design must be flagged at level 0, and an empty section says `None`. */
test("An issue's prompt asks for a Decisions section in the hand-back and the first commit body", async () => {
  const prompt = await agentPrompt(github().github, repo, 'issue', 12);
  expect(prompt).toContain('`Decisions:`');
  expect(prompt).toMatch(/Decisions:[^\n]*hand-back/);
  expect(prompt).toMatch(/Decisions:[^\n]*first commit/);
  expect(prompt).toMatch(/Decisions:[^\n]*`level = 0`/);
  expect(prompt).not.toContain('<FLAG:');
  expect(prompt).toMatch(/Decisions:[^\n]*`None`/);
});

/** A pull request's agent hands back the same Decisions check, so a fix on an open PR can't quietly undo a decision either. */
test("A pull request's prompt asks for a Decisions section in the hand-back", async () => {
  const prompt = await agentPrompt(github().github, repo, 'pr', 40);
  expect(prompt).toMatch(/Decisions:[^\n]*hand-back/);
  expect(prompt).toMatch(/Decisions:[^\n]*`level = 0`/);
  expect(prompt).not.toContain('<FLAG:');
});
