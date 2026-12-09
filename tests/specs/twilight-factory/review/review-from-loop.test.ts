import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

// #1959: tf's loop serves the review site itself. `tf review-server` only prints the loop's URL and exits.

const EXIT_MS = 15_000;

// The command's output and exit code, or a null code when it is still running after EXIT_MS.
const reviewCommand = (cwd: string, env: Record<string, string | undefined>) => {
  const child = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', chunk => {
    stdout += String(chunk);
  });
  child.stderr.on('data', chunk => {
    stderr += String(chunk);
  });
  return new Promise<{ code: number | null; stdout: string; stderr: string }>(resolve => {
    const timer = setTimeout(() => resolve({ code: null, stdout, stderr }), EXIT_MS);
    child.on('exit', code => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
};

const withFlag = () => {
  const cwd = gitRepo();
  const dir = path.join(cwd, '.tf', 'review', 'eeee');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), 'target = "pr"\nlevel = 3\ncomment = "A shortcut."\n');
  const port = 45_000 + Math.floor(Math.random() * 5000);
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${port}\n`);
  return { cwd, port };
};

test("With tf's loop running, tf review-server prints the loop's review URL and exits, and the loop serves the site there", async () => {
  const { cwd, port } = withFlag();
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review' });

  const { code, stdout } = await reviewCommand(cwd, env);
  expect(code).toBe(0);
  expect(stdout).toBe(`http://localhost:${port}/\n`);
  const rows = (await (await fetch(`http://localhost:${port}/api/reviews`)).json()) as { hash: string }[];
  expect(rows.map(({ hash }) => hash)).toEqual(['eeee']);
  expect((await fetch(`http://localhost:${port}/`)).headers.get('content-type')).toMatch(/^text\/html/);
}, 60_000);

// #1474: with no loop there is nothing to serve.
test("With no loop running, tf review-server says tf isn't running and exits", async () => {
  const { cwd } = withFlag();
  const runtime = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));

  const { code, stdout, stderr } = await reviewCommand(cwd, { ...process.env, XDG_RUNTIME_DIR: runtime });
  expect({ code, stdout }).toEqual({ code: 1, stdout: '' });
  expect(stderr).toMatch(/tf isn't running/);
}, 30_000);
