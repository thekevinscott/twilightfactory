/** `tf run` prints how many GitHub calls it made, by kind, so a reader can see where the rate limit went (#1140). */
import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const pkg = fileURLToPath(new URL('../../../../packages/twilight-factory', import.meta.url));

const tfCopy = () => {
  const copy = mkdtempSync(path.join(tmpdir(), 'tf-code-'));
  for (const entry of ['.dirsql.toml', 'dist', 'docs', 'package.json']) {
    cpSync(path.join(pkg, entry), path.join(copy, entry), { recursive: true });
  }
  symlinkSync(path.join(pkg, 'node_modules'), path.join(copy, 'node_modules'));
  return copy;
};

const tfRun = (cli: string, env: NodeJS.ProcessEnv) => {
  const child = spawn('node', [cli, 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  const out = { text: '' };
  child.stdout.on('data', (chunk: Buffer) => {
    out.text += chunk.toString();
  });
  const exited = new Promise<number | null>(resolve => {
    child.on('exit', code => resolve(code));
  });
  return { out, exited };
};

const counts = (when: string) => new RegExp(`^github calls: ${when}: pr \\d+, issue \\d+, run \\d+, graphql \\d+, other \\d+$`, 'm');

/** The loop restarts on every merge, so an hourly count alone never prints (#1140). The count prints on exit instead. */
test.skip('tf run prints its GitHub call counts when it exits on new code', async () => {
  const copy = tfCopy();
  const requests = await proxyRequests();
  const { out, exited } = tfRun(path.join(copy, 'dist/cli.js'), {
    ...process.env,
    ...proxyEnv('pr-pane/recent', requests.log),
    GH_TOKEN: 'gho_counts_exit',
    XDG_RUNTIME_DIR: runtimeDir(),
  });
  await expect.poll(() => out.text, { timeout: 15_000 }).toMatch(/^main: /m);
  appendFileSync(path.join(copy, 'dist/status-row.js'), '\n// rebuilt\n');
  expect(await exited).toBe(0);
  expect(out.text).toMatch(counts('at exit'));
}, 30_000);

const REPO = 'api.github.com/repos/thekevinscott/twilightfactory';
const LIMITED = [
  `${REPO}/actions/workflows/tests.yml/runs`,
  `${REPO}/actions/workflows/tests.yml`,
  `${REPO}/issues`,
  `${REPO}/pulls`,
  `${REPO}/commits/HEAD`,
  `${REPO}/releases/latest`,
  'api.github.com/graphql',
];

const rateLimited = (reset: number) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-rate-limit-'));
  for (const endpoint of LIMITED) {
    const base = path.join(dir, endpoint);
    mkdirSync(path.dirname(base), { recursive: true });
    writeFileSync(`${base}.403.json`, JSON.stringify({ message: 'API rate limit exceeded for user ID 248217931.' }));
    writeFileSync(
      `${base}.403.headers.json`,
      JSON.stringify({ 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) }),
    );
  }
  return dir;
};

/** Every endpoint answers 403 with no calls left. The counts print right then, when they explain the most. */
test.skip('tf run prints its GitHub call counts when it hits the rate limit', async () => {
  const reset = Math.ceil(Date.now() / 1000) + 600;
  const requests = await proxyRequests();
  const cli = path.join(pkg, 'dist/cli.js');
  const { out } = tfRun(cli, { ...process.env, ...proxyEnv(rateLimited(reset), requests.log), GH_TOKEN: 'gho_counts_limit', XDG_RUNTIME_DIR: runtimeDir() });
  await expect.poll(() => out.text, { timeout: 15_000 }).toMatch(/^main: ⏸ GitHub rate limit/m);
  await expect.poll(() => out.text, { timeout: 5000 }).toMatch(counts('at rate limit'));
}, 30_000);
