/**
 * The issue and pull-request agents' task prompts. Nobody answers an agent's question, so it decides, flags the decision in a review
 * file and commits (#1232, #1449, #1454).
 */
import { expect, test } from 'vitest';
import { issueAgentPrompt } from '../../../packages/twilight-factory/src/issue-machines.ts';
import { pullRequestAgentPrompt } from '../../../packages/twilight-factory/src/pull-request-agent.ts';
import { fakeGitHub, repo } from './implementors/fakes.ts';

const pr = { number: 40, url: 'https://github.com/owner/name/pull/40', head: 'fix-thing', base: 'main' };

const prompts = async () => {
  const { github } = fakeGitHub(({ url }) => (new URL(url).pathname.endsWith('/comments') ? [] : { title: 't', body: 'b' }));
  return { issue: await issueAgentPrompt(github, repo, 12), pullRequest: pullRequestAgentPrompt(pr, []) };
};

/**
 * Both prompts tell the agent to decide and flag rather than stop to ask. An issue agent with nothing to change commits a review
 * file, not a comment.md (#1463).
 */
test.each(['issue', 'pullRequest'] as const)("The %s agent's task says nobody will answer, so it decides, flags and commits", async kind => {
  const prompt = (await prompts())[kind];
  expect(prompt).toContain('Nobody will answer a question.');
  expect(prompt).toContain('pick the simplest choice that fits, and commit');
  expect(prompt).toContain('`.tf/review/{hash}/comment.toml`');
  expect(prompt).not.toContain('<FLAG:');
  expect(prompt).toContain(kind === 'issue' ? '`source = "issue #12"`' : '`source = "pr #40"`');
  expect(prompt).toContain('`created`');
  // #1463: an issue agent with nothing to change commits a review file instead of a comment.md.
  expect(prompt).toContain(kind === 'issue' ? 'nothing to change, commit only a review file' : 'comment.md` only when there is nothing to change');
  expect(prompt).not.toContain("can't go on without an answer");
  expect(prompt).not.toContain('could not resolve with confidence');
});
