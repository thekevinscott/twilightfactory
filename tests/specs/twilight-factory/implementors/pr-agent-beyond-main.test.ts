import { expect, test } from 'vitest';
import { agentPrompt } from '../../../../packages/twilight-factory/src/agent-prompt.ts';
import { fakeGitHub, type Request, repo } from './fakes.ts';

// #1664: a run-ci PR's agent gets, first, the failures its own run has that main's last run doesn't: what the gate blocks on.

const run = {
  id: 7,
  status: 'completed',
  conclusion: 'failure',
  created_at: '2026-12-01T00:00:00Z',
  head_sha: 'abc',
  display_title: 'Tests',
  html_url: 'https://github.com/owner/name/actions/runs/7',
};
const beyond = ['/work/tests/specs/state/json.test.ts > It reads the file', '/work/tests/specs/tests-due-failed.test.ts > It waits'];

const github = (annotations: object[]) =>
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
      return { total_count: 1, jobs: [{ id: 70, name: 'tests (1/8)', conclusion: 'failure', steps: [{ name: 'Run tests', conclusion: 'failure' }] }] };
    }
    if (pathname.endsWith('/check-runs/70/annotations')) {
      return [{ message: 'expected 1 to be 2' }];
    }
    if (pathname.endsWith('/commits/abc/check-runs')) {
      return {
        total_count: 2,
        check_runs: [
          { id: 90, name: 'Main is green' },
          { id: 91, name: 'Main is green' },
        ],
      };
    }
    if (pathname.endsWith('/check-runs/91/annotations')) {
      return annotations;
    }
    return {};
  });

test("A run-ci pull request's prompt lists the failures main doesn't have before the failed run", async () => {
  const prompt = await agentPrompt(github([{ title: 'Failures beyond main', message: beyond.join('\n') }]).github, repo, 'pr', 40);
  const listed = prompt.indexOf(beyond[0] as string);
  expect(listed).toBeGreaterThan(-1);
  expect(prompt).toContain(beyond[1]);
  expect(listed).toBeLessThan(prompt.indexOf('https://github.com/owner/name/actions/runs/7'));
});

test('A run-ci pull request whose gate listed nothing beyond main carries no list from the gate', async () => {
  const prompt = await agentPrompt(github([{ title: null, message: 'Process completed with exit code 1.' }]).github, repo, 'pr', 40);
  expect(prompt).not.toContain('Process completed with exit code 1.');
  expect(prompt).toContain('https://github.com/owner/name/actions/runs/7');
});
