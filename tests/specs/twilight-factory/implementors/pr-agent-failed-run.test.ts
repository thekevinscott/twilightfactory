import { expect, test } from 'vitest';
import { agentPrompt } from '../../../../packages/twilight-factory/src/agent-prompt.ts';
import { fakeGitHub, type Request, repo } from './fakes.ts';

// #899: agents have no GitHub access, so a run-ci PR's prompt carries its failed own tests run and asks for a fix forward.

const run = (conclusion: string) => ({
  id: 7,
  status: 'completed',
  conclusion,
  created_at: '2026-12-01T00:00:00Z',
  head_sha: 'abc',
  display_title: 'Tests',
  html_url: 'https://github.com/owner/name/actions/runs/7',
});

const github = (labels: string[], runs: object[]) =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/pulls/40')) {
      return {
        number: 40,
        html_url: 'https://github.com/owner/name/pull/40',
        head: { ref: 'fix-thing', sha: 'abc' },
        base: { ref: 'main' },
        labels: labels.map(name => ({ name })),
      };
    }
    if (pathname.endsWith('/comments')) {
      return [];
    }
    if (pathname.endsWith('/actions/workflows/tests.yml/runs')) {
      return { total_count: runs.length, workflow_runs: runs };
    }
    if (pathname.endsWith('/actions/runs/7/jobs')) {
      return { total_count: 1, jobs: [{ id: 70, name: 'test (1)', conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }] }] };
    }
    if (pathname.endsWith('/check-runs/70/annotations')) {
      return [{ message: 'expected 1 to be 2' }];
    }
    return {};
  });

test("A run-ci pull request's prompt carries its failed own tests run", async () => {
  const fake = github(['run-ci'], [run('failure')]);
  const prompt = await agentPrompt(fake.github, repo, 'pr', 40);
  expect(prompt).toContain('https://github.com/owner/name/actions/runs/7');
  expect(prompt).toContain('- test (1): failure, in step `Run tests`');
  expect(prompt).toContain('  - expected 1 to be 2');
  expect(prompt).toMatch(/fix .*forward/i);
  const listed = fake.requests.find(({ url }) => url.includes('/actions/workflows/tests.yml/runs'));
  expect(new URL(String(listed?.url)).searchParams.get('head_sha')).toBe('abc');
});

test('A run-ci pull request whose own tests run passed has no failed run in its prompt', async () => {
  const prompt = await agentPrompt(github(['run-ci'], [run('success')]).github, repo, 'pr', 40);
  expect(prompt).not.toContain('actions/runs/7');
  expect(prompt).not.toMatch(/fix .*forward/i);
});

test('A pull request without run-ci reads no tests runs for its prompt', async () => {
  const fake = github([], [run('failure')]);
  const prompt = await agentPrompt(fake.github, repo, 'pr', 40);
  expect(prompt).not.toContain('actions/runs/7');
  expect(fake.requests.some(({ url }) => url.includes('/actions/'))).toBe(false);
});
