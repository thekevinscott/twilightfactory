/** `tf state` against a running loop that answers slowly (#1462). */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { fromLoop, socketPath } from '../../../../packages/twilight-factory/src/active-session.ts';

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
});

/** A loop that had read GitHub for hours but answered past 10s showed "has not read GitHub yet" (#1462). A slow answer must still be shown, with no error. */
test('tf state waits for a running loop that answers slowly and shows its answer, with no error', async () => {
  process.env.XDG_RUNTIME_DIR = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const repo = 'thekevinscott/loop-slow-answer';
  const cwd = mkdtempSync(path.join(tmpdir(), 'tf-slow-loop-'));
  execFileSync('git', ['init', '-q'], { cwd });
  execFileSync('git', ['remote', 'add', 'origin', `git@github.com:${repo}.git`], { cwd });
  const file = socketPath(repo);
  mkdirSync(path.dirname(file), { recursive: true });
  rmSync(file, { force: true });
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
  await expect(fromLoop(cwd, '/state')).resolves.toMatchObject({ build: 1 });
}, 20_000);
