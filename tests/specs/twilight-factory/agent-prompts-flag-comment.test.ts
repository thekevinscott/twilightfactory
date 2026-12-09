import { expect, test } from 'vitest';
import { issueAgentPrompt } from '../../../packages/twilight-factory/src/issue-machines.ts';
import { pullRequestAgentPrompt } from '../../../packages/twilight-factory/src/pull-request-agent.ts';
import { fakeGitHub, repo } from './implementors/fakes.ts';

// #1963: a flag's comment follows AGENTS.md's Flags rule, written for Kevin, not one line on why.
const pr = { number: 40, url: 'https://github.com/owner/name/pull/40', head: 'fix-thing', base: 'main' };

const prompts = async () => {
  const { github } = fakeGitHub(({ url }) => (new URL(url).pathname.endsWith('/comments') ? [] : { title: 't', body: 'b' }));
  return { issue: await issueAgentPrompt(github, repo, 12), pullRequest: pullRequestAgentPrompt(pr, []) };
};

test.each(['issue', 'pullRequest'] as const)("The %s agent's task points its flag comments at AGENTS.md's Flags rule", async kind => {
  const prompt = (await prompts())[kind];
  expect(prompt).not.toContain('one line on why');
  expect(prompt).toContain("Write each flag's `comment` for Kevin as the Flags section of AGENTS.md says");
  expect(prompt).toContain('what tf now does differently, why, why it is flagged and what he should check');
});
