/**
 * `tf close` when GitHub stalls an answer, seen from the test proxy, which holds the answer back (#836, #2378). The command gives
 * each try of a read 8s; a stalled read is asked once more, and a write is never sent twice.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

const API = 'https://api.github.com/repos/thekevinscott/twilightfactory';
// Past the command's 8s per try, so only a second try can answer in time.
const HELD_MS = '15000';

const close = async (files: Record<string, string>, token: string) => {
  const fixture = mkdtempSync(path.join(tmpdir(), 'tf-stall-'));
  const repo = path.join(fixture, 'api.github.com', 'repos', 'thekevinscott', 'twilightfactory');
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), body);
  }
  const { log } = await proxyRequests();
  const env = { ...process.env, ...proxyEnv(fixture, log), GH_TOKEN: token };
  // Async: the proxy answers in this process, so a sync spawn would block its answers.
  const child = spawn(cli[0], [...cli.slice(1), 'close', '91'], { cwd: gitRepo(), env, stdio: ['ignore', 'ignore', 'ignore'] });
  const [status] = await once(child, 'close');
  return {
    status,
    sent: requestLog(log)
      .filter(({ url }) => url.startsWith(API))
      .map(({ method, url }) => `${method} ${url.split('?')[0]}`),
  };
};

/**
 * The first read of the issue's pull requests stalls and the second answers at once, so the command goes on to close the issue
 * and succeeds.
 */
test.skip('tf close asks a stalled read once more and goes on with the second answer', async () => {
  const { status, sent } = await close(
    {
      'pulls@1.json': '[]',
      'pulls@1.delay.json': HELD_MS,
      'pulls@2.json': '[]',
      'issues/91.json': JSON.stringify({ number: 91, state: 'closed' }),
    },
    'gho_stall_read',
  );
  expect(sent).toEqual([`GET ${API}/pulls`, `GET ${API}/pulls`, `PATCH ${API}/issues/91`]);
  expect(status).toBe(0);
}, 60_000);

/** Closing the issue might have landed before the stall, so tf fails rather than send it again. */
test.skip('tf close fails on a stalled write without sending it again', async () => {
  const { status, sent } = await close(
    {
      'pulls.json': '[]',
      'issues/91.json': JSON.stringify({ number: 91, state: 'closed' }),
      'issues/91.delay.json': HELD_MS,
    },
    'gho_stall_write',
  );
  expect(sent).toEqual([`GET ${API}/pulls`, `PATCH ${API}/issues/91`]);
  expect(status).toBe(1);
}, 60_000);
