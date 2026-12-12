/** Specs for turning auto-merge on and off on a pull request through GitHub's GraphQL API (#83). */
import { expect, test } from 'vitest';
import * as gh from '../src/index.js';

interface Request {
  url: string;
  body: { query: string; variables: unknown };
}

// Answers in order, one per request; the last repeats.
const fake = (...responses: unknown[]) => {
  const requests: Request[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    requests.push({ url, body: JSON.parse(init.body as string) });
    const response = responses[Math.min(requests.length, responses.length) - 1];
    return new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { github: gh.client('token', { request: { fetch } }), requests };
};

const enabled = { data: { enablePullRequestAutoMerge: { pullRequest: { number: 7 } } } };
const failed = (message: string) => ({ data: { enablePullRequestAutoMerge: null }, errors: [{ type: 'UNPROCESSABLE', message }] });

/** tf lands pull requests with a merge commit, so the history keeps each branch. */
test.skip('enableAutoMerge turns on auto-merge with a merge commit', async () => {
  const { github, requests } = fake(enabled);
  expect(await gh.enableAutoMerge(github, { nodeId: 'PR_node7', draft: false })).toBe('enabled');
  expect(requests).toHaveLength(1);
  expect(requests[0]!.url).toBe('https://api.github.com/graphql');
  expect(requests[0]!.body.query).toContain('enablePullRequestAutoMerge');
  expect(requests[0]!.body.variables).toEqual({ pullRequestId: 'PR_node7', mergeMethod: 'MERGE' });
});

/** GitHub refuses auto-merge on a draft, so tf doesn't ask. */
test.skip('enableAutoMerge skips a draft without asking GitHub', async () => {
  const { github, requests } = fake(enabled);
  expect(await gh.enableAutoMerge(github, { nodeId: 'PR_node7', draft: true })).toBe('draft');
  expect(requests).toEqual([]);
});

/** Asking twice is not an error, so a repeat tick doesn't fail. */
test.skip('enableAutoMerge treats auto-merge that is already on as done', async () => {
  const { github } = fake(failed('Pull request is already in auto merge state'));
  expect(await gh.enableAutoMerge(github, { nodeId: 'PR_node7', draft: false })).toBe('already-enabled');
});

/** GitHub won't queue auto-merge on a pull request that is ready to merge now, so tf merges it at once instead. */
test.skip('enableAutoMerge merges with a merge commit when GitHub says the pull request is already clean', async () => {
  const merged = { data: { mergePullRequest: { pullRequest: { number: 7 } } } };
  const { github, requests } = fake(failed('Pull request Pull request is in clean status'), merged);
  expect(await gh.enableAutoMerge(github, { nodeId: 'PR_node7', draft: false })).toBe('merged');
  expect(requests).toHaveLength(2);
  expect(requests[1]!.body.query).toContain('mergePullRequest(');
  expect(requests[1]!.body.variables).toEqual({ pullRequestId: 'PR_node7', mergeMethod: 'MERGE' });
});

/** GitHub says the same of an unstable pull request, so it too merges at once instead of failing (#1375). */
test.skip('enableAutoMerge merges with a merge commit when GitHub says the pull request is unstable (#1375)', async () => {
  const merged = { data: { mergePullRequest: { pullRequest: { number: 7 } } } };
  const { github, requests } = fake(failed('Pull request Pull request is in unstable status'), merged);
  expect(await gh.enableAutoMerge(github, { nodeId: 'PR_node7', draft: false })).toBe('merged');
  expect(requests).toHaveLength(2);
  expect(requests[1]!.body.query).toContain('mergePullRequest(');
  expect(requests[1]!.body.variables).toEqual({ pullRequestId: 'PR_node7', mergeMethod: 'MERGE' });
});

/** Any other refusal surfaces as an error instead of being taken as done. */
test.skip('enableAutoMerge rejects when GitHub refuses', async () => {
  const { github } = fake(failed('Auto merge is not allowed for this repository'));
  await expect(gh.enableAutoMerge(github, { nodeId: 'PR_node7', draft: false })).rejects.toThrow(/not allowed/);
});

/** Turning auto-merge off is how tf keeps a pull request from landing while its agent works (#915). */
test.skip('disableAutoMerge turns off auto-merge (#915)', async () => {
  const { github, requests } = fake({ data: { disablePullRequestAutoMerge: { pullRequest: { number: 7 } } } });
  await gh.disableAutoMerge(github, { nodeId: 'PR_node7' });
  expect(requests).toHaveLength(1);
  expect(requests[0]!.body.query).toContain('disablePullRequestAutoMerge');
  expect(requests[0]!.body.variables).toEqual({ pullRequestId: 'PR_node7' });
});
