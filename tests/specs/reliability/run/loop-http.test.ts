/**
 * tf's loop answers on a localhost HTTP port with the same handler as its unix socket, so the review site's Vite server can
 * proxy /api to it (#1959). The spec reaches the port the way the browser does, through `tf review-server` (#2370).
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, onTestFinished, test } from 'vitest';

const serve = (cwd: string, env: Record<string, string | undefined>) => {
  const child: ChildProcess = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  return new Promise<string>((resolve, reject) => {
    let out = '';
    child.stdout?.on('data', chunk => {
      out += String(chunk);
      if (out.includes('\n')) {
        resolve(out.split('\n')[0] ?? '');
      }
    });
    child.on('exit', code => reject(new Error(`review-server exited ${code} before printing a URL`)));
  });
};

/** /api/status on the review site answers the lines `tf status` reads over the socket, and an unknown route is a 404 (#1959). */
test.skip("tf's loop answers on an HTTP port with the same routes as its socket", async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('chat-context/repo', log), GH_TOKEN: 'gho_loop_http' });
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'status'], { cwd, env, encoding: 'utf8' });
  const lines = stdout.trimEnd().split('\n');
  expect(lines).toContain('  #55 "Fixture issue" [red] https://github.com/thekevinscott/twilightfactory/issues/55');

  const site = (await serve(cwd, env)).replace(/k\/[0-9a-f]+\/$/, '');
  await expect
    .poll(() =>
      fetch(`${site}api/status`).then(
        answer => answer.json(),
        () => undefined,
      ),
    )
    .toMatchObject({ lines });
  const missing = await fetch(`${site}api/nothing`);
  expect(missing.status).toBe(404);
}, 30_000);
