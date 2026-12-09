/** One dispatch of tests per commit on main, though GitHub is slow to list what tf dispatched (#1887). */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as gh from 'twilight-gh';
import { afterEach, expect, test, vi } from 'vitest';
import { currentState, mainInputs } from '../../../../packages/twilight-factory/src/current-state.ts';

const REPO = 'owner/name';
const TOKEN = 'gho_one_dispatch_per_go';
const WATCH_MS = 200;
// GitHub lists the dispatched run this long after the dispatch, and never lists tf's tf/tests mark within a tick.
const RUN_LISTED_AFTER_MS = 8000;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// The last run passed on aaa two hours ago and main is at bbb, so bbb is due a run.
const laggingGitHub = () => {
  const dispatches: string[] = [];
  let dispatchedAt: number | undefined;
  const hoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const passed = {
    id: 1,
    status: 'completed',
    conclusion: 'success',
    created_at: hoursAgo,
    run_started_at: hoursAgo,
    updated_at: hoursAgo,
    head_sha: 'aaa',
    display_title: 'Tests (plain)',
    html_url: 'https://github.com/owner/name/actions/runs/1',
  };
  const runs = () => {
    const listed = dispatchedAt !== undefined && Date.now() - dispatchedAt >= RUN_LISTED_AFTER_MS;
    const queued = { ...passed, id: 2, status: 'queued', conclusion: null, head_sha: 'bbb', created_at: new Date(dispatchedAt ?? 0).toISOString() };
    return { total_count: listed ? 2 : 1, workflow_runs: listed ? [queued, passed] : [passed] };
  };
  const reads: [string, () => unknown][] = [
    ['/commits/bbb/statuses', () => []],
    ['/actions/workflows/tests.yml/runs', runs],
    ['/commits/HEAD', () => ({ sha: 'bbb' })],
    ['/compare/aaa...bbb', () => ({ ahead_by: 1, status: 'ahead' })],
  ];
  const write = (pathname: string, body: string) => {
    if (pathname.endsWith('/actions/workflows/tests.yml/dispatches')) {
      dispatches.push(new Date().toISOString());
      dispatchedAt ??= Date.now();
      return new Response(null, { status: 204 });
    }
    return Response.json({ ...JSON.parse(body), created_at: new Date().toISOString() }, { status: 201 });
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input));
    if ((init?.method ?? 'GET').toUpperCase() === 'POST') {
      return write(pathname, String(init?.body));
    }
    const read = reads.find(([end]) => pathname.endsWith(end));
    return read ? Response.json(read[1]()) : Response.json({ message: 'Not Found' }, { status: 404 });
  };
  return { fetch, dispatches };
};

/** tf dispatched tests.yml on main twice for one commit, 3s apart (#1887). The loop reruns main right after a GO, before GitHub lists the run or the `tf/tests` mark, and that rerun must not dispatch again. */
test('One GO dispatches one run per commit, though the loop reruns main before GitHub lists the run or its mark', async () => {
  vi.stubEnv('XDG_CONFIG_HOME', mkdtempSync(path.join(tmpdir(), 'tf-one-dispatch-config-')));
  vi.stubEnv('TF_INPUT_WAIT_MS', '10000');
  const { fetch, dispatches } = laggingGitHub();
  // The dispatcher is made inside the tick, without a fetch of its own.
  vi.stubGlobal('fetch', fetch);
  const inputs = mainInputs(gh.client(TOKEN, { request: { fetch } }), REPO, WATCH_MS, () => undefined);
  try {
    await expect(currentState(TOKEN, inputs)).resolves.toMatchObject({ state: 'GO' });
    await currentState(TOKEN, inputs);
    expect(dispatches).toHaveLength(1);
  } finally {
    await inputs.stop();
  }
}, 60_000);
