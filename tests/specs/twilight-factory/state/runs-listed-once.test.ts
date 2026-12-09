/** Listing main's tests runs once per state read (#1223). */
import * as gh from 'twilight-gh';
import { expect, test } from 'vitest';
import { readState } from '../../../../packages/twilight-factory/src/current-state.ts';

/** Each listing takes about 2s on GitHub, and `tf state` listed them twice in a row while a run was in progress, close to the mod's 10s wait (#1223). */
test("Reading main's state lists its tests runs once while a run is in progress", async () => {
  const session = proxySession('state/progress');
  const { running } = await readState(gh.client('gho_runs_once', { request: { fetch: session.fetch } }), 'thekevinscott/twilightfactory');
  expect(running).toBe('plain');
  const listings = session.requests.filter(({ url }) => new URL(url).pathname.endsWith('/actions/workflows/tests.yml/runs'));
  expect(listings).toHaveLength(1);
});
