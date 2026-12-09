import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, onTestFinished, test } from 'vitest';

const cli = fileURLToPath(new URL('../../../../packages/twilight-factory/dist/cli.js', import.meta.url));

// Any 127.x address is loopback on Linux, so it stands in for a host like `myhost` that only one machine resolves.
const HOST = '127.0.0.2';
const port = () => 45_000 + Math.floor(Math.random() * 5000);

const repoWith = (files: Record<string, string>) => {
  const repo = gitRepo();
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(path.join(repo, name), text);
  }
  return repo;
};

// tf's loop serves the review site (#1959), so each spec starts one.
const withLoop = async (cwd: string) => {
  const { log } = await proxyRequests();
  return startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review' });
};

// The first line `tf review-server` prints.
const firstLine = async (cwd: string) => {
  const env = await withLoop(cwd);
  const child: ChildProcess = spawn('node', [cli, 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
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

test('The review server listens on the host and port set under [review.server] and prints that URL', async () => {
  const at = port();
  const cwd = repoWith({ '.twilightfactory.toml': `[review.server]\nhost = "${HOST}"\nport = ${at}\n` });
  const url = await firstLine(cwd);
  expect(url).toBe(`http://${HOST}:${at}/`);
  expect((await fetch(url)).headers.get('x-tf-review')).toBe('1');
}, 20_000);

test('tf review-server prints the same URL each time it runs', async () => {
  const at = port();
  const cwd = repoWith({ '.twilightfactory.toml': `[review.server]\nhost = "${HOST}"\nport = ${at}\n` });
  const env = await withLoop(cwd);
  await promisify(execFile)('node', [cli, 'review-server'], { cwd, env, timeout: 15_000 });
  const { stdout } = await promisify(execFile)('node', [cli, 'review-server'], { cwd, env, timeout: 15_000 });
  expect(stdout).toBe(`http://${HOST}:${at}/\n`);
}, 30_000);

test('.twilightfactory.local.toml is read over the committed file key by key', async () => {
  const at = port();
  const cwd = repoWith({
    '.twilightfactory.toml': `[review.server]\nhost = "127.0.0.3"\nport = ${at}\n`,
    '.twilightfactory.local.toml': `[review.server]\nhost = "${HOST}"\n`,
  });
  expect(await firstLine(cwd)).toBe(`http://${HOST}:${at}/`);
}, 20_000);
