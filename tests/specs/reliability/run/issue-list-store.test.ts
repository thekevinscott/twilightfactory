/**
 * `tf issue list` reads tf's local copy of the issues under `.twilightfactory/issues/`, never GitHub: every GitHub read
 * comes from that copy, and gh's only job is to keep it current (#3273).
 */
import { type ChildProcess, execFile, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { afterEach, describe, expect, test } from 'vitest';
import { stubBin } from '../../../claude-code.ts';

const WAIT_MS = 30_000;

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const answered = async (ready: () => boolean, tries = 150): Promise<void> => {
  if (tries === 0 || ready()) {
    return;
  }
  await sleep(100);
  return answered(ready, tries - 1);
};

// An issue as tf's loop keeps it in its local copy.
const stored = (cwd: string, number: number, state: 'open' | 'closed', title: string) => {
  const dir = path.join(cwd, '.twilightfactory/issues');
  mkdirSync(dir, { recursive: true });
  const file = {
    number,
    title,
    body: '',
    state,
    labels: ['bug'],
    author: 'octocat',
    url: `https://github.com/thekevinscott/twilightfactory/issues/${number}`,
    createdAt: '2026-12-01T00:00:00Z',
    comments: [],
  };
  writeFileSync(path.join(dir, `${number}.json`), JSON.stringify(file));
};

/** The list comes from tf's copy of the issues, so an issue GitHub's list doesn't hold still shows (#3273). */
describe('tf issue list from the local store', () => {
  /**
   * tf's copy holds open issue #501 and closed #502, which GitHub's issue list on pr-pane/recent doesn't. The open list
   * names #501 with its title, labels and link, and not #502, and the command sends GitHub nothing.
   */
  test("lists the open issues in tf's copy", async () => {
    const { log: loopLog } = await proxyRequests();
    const { log: commandLog } = await proxyRequests();
    const cwd = gitRepo();
    stored(cwd, 501, 'open', "Only in tf's copy");
    stored(cwd, 502, 'closed', "Closed in tf's copy");
    const shared = {
      ...process.env,
      TF_WATCH_MS: '600000',
      TF_REFRESH_MS: '600000',
      TF_POLL_MS: '600000',
      GH_TOKEN: 'gho_issue_store',
      PATH: `${stubBin()}:${process.env.PATH}`,
      XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')),
    };
    started.push(spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env: { ...shared, ...proxyEnv('pr-pane/recent', loopLog) }, stdio: 'ignore' }));
    const env = { ...shared, ...proxyEnv('pr-pane/recent', commandLog) };
    await answered(() => spawnSync(cli[0], [...cli.slice(1), 'active', '--json'], { cwd, env }).status === 0);
    const list = async () =>
      JSON.parse((await promisify(execFile)(cli[0], [...cli.slice(1), 'issue', 'list', '--json'], { cwd, env, encoding: 'utf8', timeout: 40_000 })).stdout) as {
        number: number;
      }[];

    await expect.poll(async () => (await list()).map(({ number }) => number), { timeout: WAIT_MS, interval: 1000 }).toContain(501);
    const issues = await list();
    expect(issues.find(({ number }) => number === 501)).toEqual({
      number: 501,
      title: "Only in tf's copy",
      state: 'open',
      author: 'octocat',
      labels: ['bug'],
      url: 'https://github.com/thekevinscott/twilightfactory/issues/501',
    });
    expect(issues.map(({ number }) => number)).not.toContain(502);
    expect(requestLog(commandLog)).toEqual([]);
  }, 90_000);
});
