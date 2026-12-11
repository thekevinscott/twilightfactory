/**
 * The review server takes its host and port from `[review.server]` in .twilightfactory.toml, with a gitignored
 * .twilightfactory.local.toml for per-machine values (#1401).
 */
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, onTestFinished, test } from 'vitest';

const cli = fileURLToPath(new URL('../../../../packages/twilight-factory/dist/cli.js', import.meta.url));

// Any 127.x address is loopback on Linux, so it stands in for a host like `myhost` that only one machine resolves.
const HOST = '127.0.0.2';
// A port the system had free on HOST a moment ago, rather than a random one that may be in use (#2342).
const port = () =>
  new Promise<number>(resolve => {
    const probe = createServer().listen(0, HOST, () => {
      const { port: free } = probe.address() as AddressInfo;
      probe.close(() => resolve(free));
    });
  });

const repoWith = (files: Record<string, string>) => {
  const repo = gitRepo();
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(path.join(repo, name), text);
  }
  return repo;
};

// What follows host and port in the address: the review site's write key, there even with no loop up yet (#3147).
const KEYED = 'k/[0-9a-f]{64}/';
const at = (host: string, listening: number | string) => new RegExp(`^http://${host.replaceAll('.', '\\.')}:${listening}/${KEYED}$`);

// The first line `tf review-server` prints. The process lives on while it serves, so it ends with the test.
const firstLine = (cwd: string) => {
  const child: ChildProcess = spawn('node', [cli, 'review-server'], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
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
 * A host set in the config is where the server listens and what it prints, so the URL Kevin opens is one his machine
 * can reach.
 */
test('The review server listens on the host and port set under [review.server] and prints that URL', async () => {
  const free = await port();
  const cwd = repoWith({ '.twilightfactory.toml': `[review.server]\nhost = "${HOST}"\nport = ${free}\n` });
  const url = await firstLine(cwd);
  expect(url).toMatch(at(HOST, free));
  expect((await fetch(url)).headers.get('x-tf-review')).toBe('1');
}, 20_000);

/**
 * Port 0 lets the system pick a free port at bind time, so servers started side by side never clash with each other or
 * with an open connection's port. Review specs picked a random port and flaked on trains when two met (#2342).
 */
test('With port 0 under [review.server], the review server listens on a free port and prints its URL', async () => {
  const cwd = repoWith({ '.twilightfactory.toml': `[review.server]\nhost = "${HOST}"\nport = 0\n` });
  const url = await firstLine(cwd);
  expect(url).toMatch(at(HOST, '[1-9]\\d*'));
  expect((await fetch(url)).headers.get('x-tf-review')).toBe('1');
}, 20_000);

/**
 * Running `tf review-server` twice reuses the server already up on the configured host rather than starting a second
 * one.
 */
test('A second review server finds the first on the configured host and prints its URL', async () => {
  const free = await port();
  const cwd = repoWith({ '.twilightfactory.toml': `[review.server]\nhost = "${HOST}"\nport = ${free}\n` });
  const first = await firstLine(cwd);
  const { stdout } = await promisify(execFile)('node', [cli, 'review-server'], { cwd, timeout: 15_000 });
  expect(stdout).toBe(`${first}\n`);
  expect(first).toMatch(at(HOST, free));
}, 30_000);

/**
 * Per-machine values override only the keys they set, so the local file can change the host and keep the committed
 * port.
 */
test('.twilightfactory.local.toml is read over the committed file key by key', async () => {
  const free = await port();
  const cwd = repoWith({
    '.twilightfactory.toml': `[review.server]\nhost = "127.0.0.3"\nport = ${free}\n`,
    '.twilightfactory.local.toml': `[review.server]\nhost = "${HOST}"\n`,
  });
  expect(await firstLine(cwd)).toMatch(at(HOST, free));
}, 20_000);
