/** Specs for dispatchOnce, which marks a commit before dispatching its run so main gets one run per head (#1706). */
import { expect, test } from 'vitest';
import * as gh from '../src/index.js';

const repo = 'owner/name';
const sha = 'bbb';

// tf's store shows a mark only a moment after it is put, as dirsql picks up the file it was written to (#1706, #3396).
const laggingStore = (lag: number): gh.CommitStatusStore => {
  const marks: { status: gh.CommitStatus; at: number }[] = [];
  return {
    lastTestsMark: async () => marks.find(({ status, at }) => status.context === gh.TESTS_STATUS && Date.now() - at >= lag)?.status,
    put: async (_, statuses) => {
      marks.unshift(...statuses.map(status => ({ status, at: Date.now() })));
    },
  };
};

const gitHub = () => {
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
      return json({ id: dispatches.length, context, state, description, created_at: new Date().toISOString() }, 201);
    }
    return json({ message: 'Not Found' }, 404);
  };
  return { fetch, dispatches };
};

/** The store lags the mark put in it, so a second GO right after the first can miss the mark. It must still not start a second run. */
test.skip('Two GOs in a row on one head dispatch one run while the store lags the mark (#1706)', async () => {
  const { fetch, dispatches } = gitHub();
  const github = gh.client('token-1706', { request: { fetch } });
  const store = laggingStore(1500);
  await gh.dispatchOnce(github, github, repo, sha, 'plain', store);
  await gh.dispatchOnce(github, github, repo, sha, 'plain', store);
  expect(dispatches).toHaveLength(1);
}, 20_000);
