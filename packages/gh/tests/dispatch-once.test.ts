/** Specs for dispatchOnce, which marks a commit before dispatching its run so main gets one run per head (#1706). */
import { expect, test } from 'vitest';
import * as gh from '../src/index.js';

const repo = 'owner/name';
const sha = 'bbb';

// GitHub lists a commit's new status only a moment after it took the write, as its reads can lag its writes (#1706).
const laggingGitHub = (lag: number) => {
  const statuses: { context: string; state: string; created_at: string; description: string }[] = [];
  const dispatches: string[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    const method = init.method ?? 'GET';
    const json = (body: unknown, status = 200) => Response.json(body, { status });
    if (method === 'POST' && url.endsWith('/dispatches')) {
      dispatches.push(new Date().toISOString());
      return new Response(null, { status: 204 });
    }
    if (method === 'POST' && url.endsWith(`/statuses/${sha}`)) {
      const { context, state, description } = JSON.parse(init.body as string);
      const status = { context, state, description, created_at: new Date().toISOString() };
      statuses.unshift(status);
      return json(status, 201);
    }
    if (method === 'GET' && url.includes(`/commits/${sha}/statuses`)) {
      return json(statuses.filter(({ created_at }) => Date.now() - new Date(created_at).getTime() >= lag));
    }
    return json({ message: 'Not Found' }, 404);
  };
  return { fetch, dispatches };
};

/** GitHub's status list lags its writes, so a second GO right after the first can miss the mark. It must still not start a second run. */
test("Two GOs in a row on one head dispatch one run while GitHub's list lags the mark (#1706)", async () => {
  const { fetch, dispatches } = laggingGitHub(1500);
  const github = gh.client('token-1706', { request: { fetch } });
  await gh.dispatchOnce(github, github, repo, sha, 'plain');
  await gh.dispatchOnce(github, github, repo, sha, 'plain');
  expect(dispatches).toHaveLength(1);
}, 20_000);
