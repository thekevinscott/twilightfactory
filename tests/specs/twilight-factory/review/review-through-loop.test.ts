/**
 * tf's loop holds the one dirsql instance per checkout, and the review server reads review files through the loop's API
 * instead of indexing them itself (#1474).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

// A `node` first on PATH that logs each `node -e` it runs: every dirsql table's hook is one, so an instance that
// opens in a process with this PATH shows in the log.
const hookLog = () => {
  const bin = mkdtempSync(path.join(tmpdir(), 'tf-hook-node-'));
  const log = path.join(bin, 'hooks.log');
  writeFileSync(path.join(bin, 'node'), `#!/bin/sh\n[ "$1" = "-e" ] && echo "$@" >> '${log}'\nexec '${process.execPath}' "$@"\n`);
  chmodSync(path.join(bin, 'node'), 0o755);
  return { bin, read: () => (existsSync(log) ? readFileSync(log, 'utf8') : '') };
};

const serve = (cwd: string, env: Record<string, string | undefined>) => {
  const child: ChildProcess = spawn(process.execPath, [cli[1] ?? '', 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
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

/**
 * Two dirsql instances on one checkout would double the indexing work, so a stub `node` on PATH logs any dirsql hook
 * the server starts, and the log must stay empty.
 */
test("With tf's loop running, the review server answers /api/reviews without opening a dirsql instance of its own", async () => {
  const cwd = gitRepo();
  const dir = path.join(cwd, '.tf', 'review', 'eeee');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), 'target = "pr"\nlevel = 3\ncomment = "A shortcut."\n');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review' });
  const hooks = hookLog();
  const url = await serve(cwd, { ...env, PATH: `${hooks.bin}:${env.PATH}` });

  const rows = (await (await fetch(`${url}api/reviews`)).json()) as { hash: string }[];
  expect(rows.map(({ hash }) => hash)).toEqual(['eeee']);
  expect(hooks.read()).toBe('');
}, 30_000);

/**
 * Without a loop the server refuses with 503 rather than opening dirsql itself. Kevin, #1474: "if tf is down the
 * frontend should be down too".
 */
test("With no loop running, the review server answers /api/reviews that tf isn't running, without opening a dirsql instance", async () => {
  const cwd = gitRepo();
  const dir = path.join(cwd, '.tf', 'review', 'ffff');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), 'target = "pr"\nlevel = 3\ncomment = "A shortcut."\n');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  const hooks = hookLog();
  const runtime = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const url = await serve(cwd, { ...process.env, XDG_RUNTIME_DIR: runtime, PATH: `${hooks.bin}:${process.env.PATH}` });

  const answer = await fetch(`${url}api/reviews`);
  expect(answer.status).toBe(503);
  expect(await answer.json()).toEqual({ error: "tf isn't running" });
  expect(hooks.read()).toBe('');
}, 30_000);
