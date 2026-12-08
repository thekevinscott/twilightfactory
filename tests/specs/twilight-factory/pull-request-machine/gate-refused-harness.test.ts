import * as gh from 'twilight-gh';
import { expect, test } from 'vitest';
import { decide } from '../../../../.github/scripts/main-is-green.mjs';
import { agentPrompt } from '../../../../packages/twilight-factory/src/agent-prompt.ts';
import { type OpenPullRequest, ownTestsFailed, pullRequestFacts } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { fakeGitHub, type Request, repo } from '../implementors/fakes.ts';

// #1794: "Main is green" refuses a run-ci pull request that changes the test harness before it dispatches tests.yml, so
// the head never gets a run. The pull request still gets an agent, told the gate's reason.

const pr: OpenPullRequest = {
  number: 40,
  nodeId: 'PR_40',
  draft: false,
  head: 'fix-thing',
  base: 'main',
  headSha: 'abc',
  url: 'https://github.com/owner/name/pull/40',
  autoMerge: false,
  labels: ['run-ci'],
};

const HARNESS = "run-ci: this pull request changes what its own run tests (.github/workflows/tests.yml), so that run can't judge it";
const DISPATCHED = 'run-ci: no tests.yml run on this head; dispatched one, waiting on it';

const github = (reason: string) =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/pulls/40')) {
      return { number: 40, html_url: pr.url, head: { ref: 'fix-thing', sha: 'abc' }, base: { ref: 'main' }, labels: [{ name: 'run-ci' }] };
    }
    if (pathname.endsWith('/actions/workflows/tests.yml/runs')) {
      return { total_count: 0, workflow_runs: [] };
    }
    if (pathname.endsWith('/check-runs/90/annotations')) {
      return [{ message: reason, annotation_level: 'failure' }];
    }
    if (pathname.endsWith('/check-runs')) {
      return {
        total_count: 1,
        check_runs: [{ id: 90, name: 'Main is green', status: 'completed', conclusion: 'failure', completed_at: '2026-12-08T00:05:00Z' }],
      };
    }
    if (pathname.endsWith('/comments')) {
      return [];
    }
    if (pathname.includes('/commits/')) {
      return { commit: { committer: { date: '2026-12-08T00:00:00Z' } } };
    }
    return {};
  });

test('A run-ci pull request the gate refused for a test-harness change, with no tests run on its head, gets an agent', async () => {
  expect(await ownTestsFailed(github(HARNESS).github, repo, pr)).toBe(true);
});

test('A run-ci pull request whose gate failed while it dispatched its tests run waits on that run', async () => {
  expect(await ownTestsFailed(github(DISPATCHED).github, repo, pr)).toBe(false);
});

test("The agent on a run-ci pull request the gate refused for a test-harness change is told the gate's reason", async () => {
  const prompt = await agentPrompt(github(HARNESS).github, repo, 'pr', 40);
  expect(prompt).toContain(HARNESS);
  expect(prompt).toMatch(/move the test-harness change out of this pull request/i);
});

// #1796: a refused head can stay refused for many ticks. Its check run never changes, so tf reads its annotations once.
test("tf reads a refused run-ci pull request's gate annotations at most once per check run, over several ticks", async () => {
  const { github: client, requests } = github(HARNESS);
  const facts = pullRequestFacts();
  for (let tick = 0; tick < 3; tick += 1) {
    expect(await ownTestsFailed(client, repo, pr, undefined, facts)).toBe(true);
  }
  expect(requests.filter(({ url }) => url.includes('/check-runs/90/annotations'))).toHaveLength(1);
});

// #1796: tf tells the refusal by the gate's wording, so a reworded gate must fail here, not silently.
test("The gate's harness refusal carries the wording tf matches", () => {
  const { message } = decide({ optedIn: true, harnessChanges: ['.github/workflows/tests.yml'] });
  expect(message).toContain(gh.HARNESS_REFUSAL);
  expect(message).toBe(HARNESS);
});
