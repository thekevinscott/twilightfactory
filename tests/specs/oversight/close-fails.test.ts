/** `tf close` when GitHub fails to close a pull request (#1544). */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

/**
 * tf closes the pull requests first, so a failure there leaves the issue open for another press (#1057). The proxy answers in this
 * process, so the CLI runs async: a sync spawn would block its answers.
 */
test.skip('tf close leaves the issue open when closing its pull request fails', async () => {
  const fixture = mkdtempSync(path.join(tmpdir(), 'tf-close-fails-'));
  const repo = path.join(fixture, 'api.github.com', 'repos', 'thekevinscott', 'twilightfactory');
  mkdirSync(path.join(repo, 'pulls'), { recursive: true });
  mkdirSync(path.join(repo, 'issues'), { recursive: true });
  writeFileSync(path.join(repo, 'pulls', '92.500.json'), JSON.stringify({ message: 'Server Error' }));
  writeFileSync(path.join(repo, 'issues', '91.json'), JSON.stringify({ number: 91, state: 'closed' }));
  const { log } = await proxyRequests();
  const env = { ...process.env, ...proxyEnv(fixture, log), GH_TOKEN: 'gho_close' };
  const close = spawn(cli[0], [...cli.slice(1), 'close', '91', '92'], { cwd: gitRepo(), env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  close.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const [status] = await once(close, 'close');
  expect(status).toBe(1);
  expect(stderr).toContain("tf: couldn't close #91");
  expect(requestLog(log).filter(({ method, url }) => method === 'PATCH' && url.endsWith('/issues/91'))).toEqual([]);
}, 60_000);
