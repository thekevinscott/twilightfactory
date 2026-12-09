/**
 * tf's loop serves the mod pane's snapshot in one read at /pane, which the review site reaches as /api/pane, so the
 * browser draws from the same reads as the mod: the state with its status row, issue and pull-request rows, epics and
 * failures, plus settings and scheduled agents (#2102).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { loopUrl, serveActiveSession } from '../../../../packages/twilight-factory/src/active-session.ts';

const servers: { close: () => void }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
});

/** One GET of /pane answers the state, the settings and the scheduled agents the mod reads, each from its own read (#2102). */
test("tf's loop serves the mod pane's snapshot at /pane", async () => {
  process.env.XDG_RUNTIME_DIR = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const repo = 'thekevinscott/loop-pane';
  servers.push(
    serveActiveSession(repo, {
      state: async () => ({ issues: [{ number: 7, title: 'Seven' }], builtAt: new Date().toISOString() }),
      status: async () => ['one line'],
      settings: { list: async () => ({ autoPickup: true }), set: async () => ({}) },
      agents: async () => [{ name: 'nightly' }],
    }),
  );
  await expect
    .poll(() =>
      fetch(`${loopUrl(repo)}pane`).then(
        async response => ({ status: response.status, body: await response.json() }),
        () => undefined,
      ),
    )
    .toMatchObject({
      status: 200,
      body: {
        state: { issues: [{ number: 7, title: 'Seven' }] },
        settings: { autoPickup: true },
        agents: [{ name: 'nightly' }],
      },
    });
}, 20_000);
