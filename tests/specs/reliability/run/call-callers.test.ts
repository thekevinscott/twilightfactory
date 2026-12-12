/** `tf run` prints which watcher or read spent its GitHub calls, so a reader can tell what to cut when the loop eats the shared rate limit (#2954). */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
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

const cli = fileURLToPath(new URL('../../../../packages/twilight-factory/dist/cli.js', import.meta.url));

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

// The loop prints its callers once, when it pauses, and a read counts only once answered. So /pulls answers at once and
// the rest late: the limit it hits is the one the line is sure to cover (#3601).
const PULLS = `${REPO}/pulls`;
const LATE_MS = '2000';

const rateLimited = (reset: number) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-callers-'));
  for (const endpoint of LIMITED) {
    const base = path.join(dir, endpoint);
    mkdirSync(path.dirname(base), { recursive: true });
    writeFileSync(`${base}.403.json`, JSON.stringify({ message: 'API rate limit exceeded for user ID 248217931.' }));
    writeFileSync(
      `${base}.403.headers.json`,
      JSON.stringify({ 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) }),
    );
    if (endpoint !== PULLS) {
      writeFileSync(`${base}.403.delay.json`, LATE_MS);
    }
  }
  return dir;
};

// Each entry is the caller (a watcher's poll or webhook, the endpoint cache, a stream, or a plain read), the request's
// method and route with the repository left out, and its count.
const entry = String.raw`\S+(?: \S+)? [A-Z]+ /\S* \d+`;
const byCaller = (when: string) => new RegExp(`^github calls by caller: ${when}: ${entry}(?:, ${entry})*$`, 'm');

/**
 * The kinds alone said pull request reads cost most, but not whose (#2954). Each count names its caller and route. The other
 * reads answer late, so the pause can't print before /pulls is counted (#3601).
 */
test.skip('tf run prints its GitHub calls by caller and route', async () => {
  const reset = Math.ceil(Date.now() / 1000) + 600;
  const requests = await proxyRequests();
  const child = spawn('node', [cli, 'run'], {
    cwd: gitRepo(),
    env: { ...process.env, ...proxyEnv(rateLimited(reset), requests.log), GH_TOKEN: 'gho_callers_limit', XDG_RUNTIME_DIR: runtimeDir() },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  started.push(child);
  const out = { text: '' };
  child.stdout.on('data', (chunk: Buffer) => {
    out.text += chunk.toString();
  });
  await expect.poll(() => out.text, { timeout: 15_000 }).toMatch(/^main: ⏸ GitHub rate limit/m);
  await expect.poll(() => out.text, { timeout: 5000 }).toMatch(byCaller('at rate limit'));
  expect(out.text).toMatch(/^github calls by caller: at rate limit: .*\bGET \/pulls\b/m);
}, 30_000);
