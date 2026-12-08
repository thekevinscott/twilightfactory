import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { agentPrompt } from '../../../../packages/twilight-factory/src/agent-prompt.ts';
import { checkout, fakeGitHub, type Request, repo } from './fakes.ts';

// #1721: a run-ci PR's agent may not use gh or run specs, so tf writes its failed run's whole log into the worktree and
// the prompt points at it. A prompt with only the parsed failures left the agent guessing at the rest.

const run = {
  id: 7,
  status: 'completed',
  conclusion: 'failure',
  created_at: '2026-12-01T00:00:00Z',
  head_sha: 'abc',
  display_title: 'Tests',
  html_url: 'https://github.com/owner/name/actions/runs/7',
};

const ESC = '\u001b';
const red = (text: string) => `${ESC}[31m${text}${ESC}[39m`;
const stamped = (line: string) => `2026-12-01T00:00:00.000Z ${line}`;
// The failure sits far above the log's last 400 lines.
const noise = Array.from({ length: 600 }, (_, index) => ` ✓ tests/specs/other.test.ts > passes ${index}`);
const log = [
  '##[group]Run tests',
  `${red('×')} tests/specs/tab.test.ts > shows the tab`,
  red("AssertionError: expected 'one' to be 'two'"),
  ...noise,
  '##[error]Process completed with exit code 1.',
]
  .map(stamped)
  .join('\n');

const github = () =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/pulls/40')) {
      return {
        number: 40,
        html_url: 'https://github.com/owner/name/pull/40',
        head: { ref: 'fix-thing', sha: 'abc' },
        base: { ref: 'main' },
        labels: [{ name: 'run-ci' }],
      };
    }
    if (pathname.endsWith('/comments')) {
      return [];
    }
    if (pathname.endsWith('/actions/workflows/tests.yml/runs')) {
      return { total_count: 1, workflow_runs: [run] };
    }
    if (pathname.endsWith('/actions/runs/7/jobs')) {
      return { total_count: 1, jobs: [{ id: 70, name: 'test (1)', conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }] }] };
    }
    if (pathname.endsWith('/actions/jobs/70/logs')) {
      return log;
    }
    if (pathname.endsWith('/check-runs/70/annotations')) {
      return [];
    }
    return {};
  });

test("A run-ci pull request's agent gets its failed run's log in its worktree, and its prompt points at it", async () => {
  const { cwd } = checkout();
  const prompt = await agentPrompt(github().github, repo, 'pr', 40, cwd);
  const file = path.join(cwd, '.worktrees', 'fix-thing', '.state', 'pr', 'failed-run.log');
  expect(existsSync(file)).toBe(true);
  const written = readFileSync(file, 'utf8');
  expect(written).toContain("AssertionError: expected 'one' to be 'two'");
  expect(written).toContain('tests/specs/tab.test.ts > shows the tab');
  expect(written).not.toContain(ESC);
  expect(prompt).toContain('.state/pr/failed-run.log');
});
