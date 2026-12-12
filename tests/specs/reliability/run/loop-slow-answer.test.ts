/**
 * `tf state` against a running loop that answers slowly (#1462). A server of the spec's own listens on the loop's socket
 * in a runtime folder of the spec's own, so the CLI asks it as it would the loop (#2370).
 */
import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, test } from 'vitest';

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
});

/** A loop that had read GitHub for hours but answered past 10s showed "has not read GitHub yet" (#1462). A slow answer must still be shown, with no error. */
test.skip('tf state waits for a running loop that answers slowly and shows its answer, with no error', async () => {
  const runtime = runtimeDir();
  const repo = 'thekevinscott/loop-slow-answer';
  const cwd = gitRepo(repo);
  // The loop's socket: one per repository, named after it, in the runtime folder's twilightfactory/.
  const file = path.join(runtime, 'twilightfactory', `${repo.replaceAll(/[^A-Za-z0-9]+/g, '-')}.sock`);
  mkdirSync(path.dirname(file), { recursive: true });
  const server = createServer((_req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ build: 1, builtAt: new Date().toISOString(), warnings: [] }));
    }, 11_000);
  });
  servers.push(server);
  await new Promise<void>(resolve => {
    server.listen(file, resolve);
  });
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], {
    cwd,
    env: { ...process.env, GH_TOKEN: 'gho_loop_slow_answer', XDG_RUNTIME_DIR: runtime },
    encoding: 'utf8',
  });
  expect(JSON.parse(stdout)).toMatchObject({ build: 1 });
}, 20_000);
