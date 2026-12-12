/**
 * tf keeps the commit statuses it reads on main in its local store under `.twilightfactory/statuses/`, and reads them
 * from there: every GitHub read comes from the store, and gh's job is to keep it current (#3396, #3273).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const HOUR_MS = String(60 * 60 * 1000);

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');

// Hourly timers, so only the loop's first tick and first poll can act.
const runLoop = async (fixture: string, token: string, cwd: string) => {
  const requests = await proxyRequests();
  const env = {
    ...process.env,
    ...proxyEnv(fixture, requests.log),
    GH_TOKEN: token,
    TF_REFRESH_MS: HOUR_MS,
    TF_WATCH_MS: HOUR_MS,
    TF_POLL_MS: HOUR_MS,
    XDG_RUNTIME_DIR: runtimeDir(),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  return { requests, output: () => output };
};

const storeFile = (cwd: string, sha: string) => path.join(cwd, '.twilightfactory/statuses', `${sha}.json`);

const stored = (cwd: string, sha: string): unknown[] => {
  try {
    return (JSON.parse(readFileSync(storeFile(cwd, sha), 'utf8')) as { statuses: unknown[] }).statuses;
  } catch {
    return [];
  }
};

/** Main's commit statuses live in tf's store, which tf fills from GitHub and reads instead of GitHub (#3396). */
describe.skip("main's commit statuses in the local store", () => {
  /** GitHub lists tf's `tf/tests` mark on main's head, bbb. tf copies it into its store. */
  test("tf copies main's head's statuses from GitHub into its store", async () => {
    const cwd = gitRepo();
    await runLoop('run/dispatched-recently', 'gho_statuses_copied', cwd);
    await expect
      .poll(() => stored(cwd, 'bbb'), { timeout: 15_000 })
      .toContainEqual(expect.objectContaining({ context: 'tf/tests', state: 'pending', createdAt: '2099-01-01T00:00:00Z' }));
  }, 30_000);

  /**
   * GitHub lists no mark on main's head, but tf's store holds a `tf/tests` mark from a moment ago. The GO reads the
   * store, so it skips the dispatch and says when the head was dispatched.
   */
  test("A GO reads tf's mark from the store, not GitHub, and skips the dispatch", async () => {
    const cwd = gitRepo();
    const at = new Date().toISOString();
    mkdirSync(path.dirname(storeFile(cwd, 'bbb')), { recursive: true });
    const mark = { context: 'tf/tests', state: 'pending', description: 'tf dispatched tests.yml (plain)', url: null, createdAt: at };
    writeFileSync(storeFile(cwd, 'bbb'), JSON.stringify({ sha: 'bbb', statuses: [mark] }));
    const { requests, output } = await runLoop('state/tests-due', 'gho_statuses_store_go', cwd);
    await expect
      .poll(output, { timeout: 15_000 })
      .toMatch(
        new RegExp(
          `^tf: main: GO did not dispatch: tests\\.yml was dispatched on bbb at ${at.replace(/\./g, '\\.')}; waiting for GitHub to list its run$`,
          'm',
        ),
      );
    expect(requestLog(requests.log).filter(isDispatch)).toEqual([]);
  }, 30_000);
});
