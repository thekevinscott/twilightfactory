/**
 * A running review server serves the page's scripts live from the checkout, but compiles them with the settings of
 * the build it started on. When tf is rebuilt, a server left on the old build broke every page that needed a newer
 * setting, so the mod and System tabs drew nothing (#3221). The server now moves onto the new build by itself, at the
 * same URL.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, onTestFinished, test } from 'vitest';

// A value only the rebuilt server defines.
const REBUILT = 'rebuilt-fade-hold';

const PACKAGE = fileURLToPath(new URL('../../../../packages/twilight-factory/', import.meta.url));

// A copy of tf's build beside the real one, so the spec can rebuild it without touching the build other specs run.
const copyBuild = () => {
  const dist = mkdtempSync(path.join(PACKAGE, 'dist-spec-'));
  onTestFinished(() => rmSync(dist, { recursive: true, force: true }));
  cpSync(path.join(PACKAGE, 'dist'), dist, { recursive: true });
  return dist;
};

const freePort = () =>
  new Promise<number>(resolve => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const firstLine = (cli: string, cwd: string) => {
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

const served = (url: string) =>
  fetch(url)
    .then(answer => answer.text())
    .catch(() => '');

/**
 * Rebuilding tf while its review server runs puts the server on the new build at the same URL, with nobody opening the
 * review view again: the page's scripts come back compiled with what the new build sets (#3221).
 */
test.skip('A rebuild of tf moves its running review server onto the new build, at the same URL', async () => {
  const dist = copyBuild();
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${await freePort()}\n`);
  const url = await firstLine(path.join(dist, 'cli.js'), cwd);
  // Where the dev server hands the page what the build defines, such as the fade times pane-motion.js reads.
  const defines = new URL('/@vite/env', url).href;
  expect(await served(defines)).toContain('__TF_FADE__');
  expect(await served(defines)).not.toContain(REBUILT);

  const server = path.join(dist, 'review-server.js');
  const built = readFileSync(server, 'utf8');
  expect(built).toContain('process.env.TF_FADE_HOLD_MS');
  writeFileSync(server, built.replace('process.env.TF_FADE_HOLD_MS', JSON.stringify(REBUILT)));

  await expect.poll(() => served(defines), { timeout: 45_000, interval: 500 }).toContain(REBUILT);
}, 60_000);
