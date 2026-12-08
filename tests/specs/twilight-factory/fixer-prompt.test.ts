import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { agentPrompt } from '../../../packages/twilight-factory/src/agent-prompt.ts';
import { fakeGitHub, repo } from './implementors/fakes.ts';

// #1630: on #1593 the fixer read "don't fix main in your PR" as its own rule and quit with no commits.

const fixerGitHub = () =>
  fakeGitHub(({ url }) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/comments')) {
      return [];
    }
    if (pathname.endsWith('/graphql')) {
      return { data: { repository: { issue: { closedByPullRequestsReferences: { nodes: [] } } } } };
    }
    if (pathname.endsWith('/runs')) {
      return { total_count: 0, workflow_runs: [] };
    }
    if (pathname.endsWith('/check-runs')) {
      return { total_count: 0, check_runs: [] };
    }
    if (pathname.includes('/pulls/')) {
      return { html_url: 'https://github.com/owner/name/pull/40', head: { ref: 'issue-12', sha: 'abc' }, base: { ref: 'main' }, labels: [{ name: 'run-ci' }] };
    }
    return { title: 'Tests on main failed', body: 'Run 1 failed.', labels: [{ name: 'red' }, { name: 'claim' }] };
  }).github;

test.each([
  ['issue', 12],
  ['pr', 40],
] as const)("The fixer's %s task says it is the fixer, owns main's failures and has no nothing-to-change exit", async (kind, target) => {
  const prompt = await agentPrompt(fixerGitHub(), repo, kind, target);
  expect(prompt.startsWith('You are the fixer.')).toBe(true);
  expect(prompt).toContain("Every failure in main's last tests run is yours to fix, whether or not your branch caused it.");
  expect(prompt).toContain('Finish only with commits.');
  expect(prompt).not.toContain('comment.md');
  expect(prompt).not.toMatch(/nothing to change/i);
});

test("A task that isn't the fixer's doesn't call its agent the fixer", async () => {
  const { github } = fakeGitHub(({ url }) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/comments')) {
      return [];
    }
    if (pathname.includes('/pulls/')) {
      return { html_url: 'u', head: { ref: 'issue-12', sha: 'abc' }, base: { ref: 'main' }, labels: [] };
    }
    return { title: 't', body: 'b', labels: [] };
  });
  expect(await agentPrompt(github, repo, 'issue', 12)).not.toContain('You are the fixer.');
  expect(await agentPrompt(github, repo, 'pr', 40)).not.toContain('You are the fixer.');
});

const root = path.resolve(import.meta.dirname, '../../..');
const docs = ['AGENTS.md', 'packages/twilight-factory/docs/context.md', 'packages/twilight-factory/mod/worker/tf-worker.md'];

test.each(docs)('%s scopes "don\'t fix main in your PR" to agents that aren\'t the fixer, in the same sentence', doc => {
  const sentences = readFileSync(path.join(root, doc), 'utf8').split(/(?<=[.!?])\s+/);
  const rule = sentences.filter(sentence => /don't fix `main`/i.test(sentence));
  expect(rule.length).toBeGreaterThan(0);
  for (const sentence of rule) {
    expect(sentence).toMatch(/unless you are the fixer/i);
  }
});
