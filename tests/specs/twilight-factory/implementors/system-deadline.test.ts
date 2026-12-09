/**
 * A GO whose dispatch never answered held the main machine for six hours with nothing logged (#1680). The action must settle by its deadline, so the tick reports an error and the next tick tries again.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import * as gh from 'twilight-gh';
import { expect, test } from 'vitest';
import { systemImplementor } from '../../../../packages/twilight-factory/src/implementors/system.ts';
import { repo } from './fakes.ts';

/** A hung request is the worst case: no error and no answer. The deadline turns it into a failure with a message that names the action and its limit. */
test('A GO whose dispatch never answers fails by its deadline', async () => {
  const fetch = (url: string, init: { method?: string }) =>
    (init.method ?? 'GET') === 'GET' && !url.includes('/dispatches')
      ? Promise.resolve(Response.json([]))
      : new Promise<Response>(() => {
          /* never answers */
        });
  const github = gh.client('token', { request: { fetch } }, { paced: false });
  const go = systemImplementor({ github, dispatcher: github, repo, head: 'abcdef0123', lastRun: null, deadline: 200 }).GO();
  const settled = await Promise.race([
    go.then(
      () => 'resolved',
      (error: unknown) => String(error),
    ),
    sleep(2000, 'still pending'),
  ]);
  expect(settled).toMatch(/GO took over 0\.2s/);
});
