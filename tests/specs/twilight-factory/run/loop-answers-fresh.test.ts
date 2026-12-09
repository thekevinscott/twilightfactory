import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { askLoop, serveActiveSession } from '../../../../packages/twilight-factory/src/active-session.ts';

const servers: { close: () => void }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
});

// #1573: the loop answered each read with the snapshot built for the read before it, so the pane showed a closed issue
// as open until its next read, 90s later. A build that answers at once is what the read gets.
test("tf's running loop answers a state read with a quick build, not the one before it", async () => {
  process.env.XDG_RUNTIME_DIR = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const repo = 'thekevinscott/loop-answers-fresh';
  let open = 1;
  servers.push(serveActiveSession(repo, { state: async () => ({ open }), status: async () => [] }));
  await expect
    .poll(() =>
      askLoop(repo, 'GET', '/state').then(
        ({ body }) => body,
        () => undefined,
      ),
    )
    .toMatchObject({ open: 1 });
  open = 0;
  expect((await askLoop(repo, 'GET', '/state')).body).toMatchObject({ open: 0 });
}, 20_000);
