import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { issueAgentPrompt } from '../../../packages/twilight-factory/src/issue-machines.ts';
import { fakeGitHub, repo } from './implementors/fakes.ts';

// #919: the spec lands alone in the first commit, and its quoted failure under `Red:` opens the PR body.

const root = fileURLToPath(new URL('../../../', import.meta.url));

test("The issue agent's task asks for the failing spec alone in the first commit, with its failure under Red:", async () => {
  const { github } = fakeGitHub(({ url }) => (new URL(url).pathname.endsWith('/comments') ? [] : { title: 't', body: 'b' }));
  const prompt = await issueAgentPrompt(github, repo, 12);
  expect(prompt).toContain('first commit holds only the new or changed spec');
  expect(prompt).toContain('`Red:`');
  expect(prompt).toMatch(/don't run the spec again/i);
});

test.each(['packages/twilight-factory/mod/worker/tf-worker.md', 'AGENTS.md'])('%s asks for the red commit and the Red: section', file => {
  const text = readFileSync(`${root}${file}`, 'utf8');
  expect(text).toContain('only the new or changed spec');
  expect(text).toContain('`Red:`');
});
