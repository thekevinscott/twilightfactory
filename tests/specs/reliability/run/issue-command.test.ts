/**
 * `tf issue` is the one way to read and file issues: show one, list them, search them and file a new one (#2662). Its
 * answers name no GitHub fields, so another backend, such as GitLab, could answer the same commands.
 */
import { type ChildProcess, execFile, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { afterEach, describe, expect, test } from 'vitest';
import { stubBin } from '../../../claude-code.ts';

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

const slow = { TF_WATCH_MS: '600000', TF_REFRESH_MS: '600000', TF_POLL_MS: '600000' };

const runtime = () => ({
  ...process.env,
  ...slow,
  GH_TOKEN: 'gho_issue_command',
  PATH: `${stubBin()}:${process.env.PATH}`,
  XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')),
});

// Async, since the test proxy answers the loop from this process: a sync run would block it until the command times out.
const command =
  (cwd: string, env: NodeJS.ProcessEnv) =>
  async (...args: string[]) =>
    JSON.parse((await promisify(execFile)(cli[0], [...cli.slice(1), ...args], { cwd, env, encoding: 'utf8', timeout: 40_000 })).stdout);

// The loop on pr-pane/recent, whose issue list holds open issues #91 and #90, closed ones, and pull requests.
const withLoop = async () => {
  const { log: loopLog } = await proxyRequests();
  const { log: commandLog } = await proxyRequests();
  const cwd = gitRepo();
  const shared = runtime();
  started.push(spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env: { ...shared, ...proxyEnv('pr-pane/recent', loopLog) }, stdio: 'ignore' }));
  const env = { ...shared, ...proxyEnv('pr-pane/recent', commandLog) };
  await answered(() => spawnSync(cli[0], [...cli.slice(1), 'active', '--json'], { cwd, env }).status === 0);
  return { tf: command(cwd, env), commandLog };
};

const numbers = (issues: { number: number }[]) => issues.map(({ number }) => number);

// The list reads tf's local copy of the issues, which the loop fills from GitHub once it starts (#3273).
const filled = { timeout: 30_000, interval: 500 };

/**
 * Reading issues goes through tf's loop, as `tf issue <number>` does (#1391), and pull requests never count as issues.
 * The loop answers from its local copy of the issues, so each list waits for the copy to fill (#3273).
 */
describe('tf issue list', () => {
  /** With no state named, the open issues, newest first, each with its title, state, labels and link. */
  test('lists the open issues and no pull requests', async () => {
    const { tf, commandLog } = await withLoop();
    await expect.poll(async () => numbers(await tf('issue', 'list', '--json')), filled).toEqual([91, 90]);
    const issues = await tf('issue', 'list', '--json');
    expect(issues[1]).toEqual({
      number: 90,
      title: 'Open since last week',
      state: 'open',
      author: expect.any(String),
      labels: expect.any(Array),
      url: expect.stringContaining('/90'),
    });
    expect(requestLog(commandLog)).toEqual([]);
  }, 90_000);

  /** `--state closed` lists only closed issues. */
  test('lists the closed issues', async () => {
    const { tf } = await withLoop();
    await expect.poll(async () => numbers(await tf('issue', 'list', '--state', 'closed', '--json')), filled).toEqual([89, 87, 86, 85, 83, 82]);
  }, 90_000);

  /** `--search` keeps the issues whose title or body holds the text, ignoring case, open or closed. */
  test('searches the issues by text', async () => {
    const { tf } = await withLoop();
    await expect.poll(async () => numbers(await tf('issue', 'list', '--state', 'all', '--search', 'CLOSED ON THE 2', '--json')), filled).toEqual([89, 87, 85]);
  }, 90_000);
});

/** Filing an issue is a write, so it needs no loop, like `tf close` and `tf claim`. */
describe('tf issue create', () => {
  /** It sends the title, body and labels once, and prints the new issue's number and link. */
  test('files an issue and prints its number and link', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tf-issue-create-'));
    const repo = path.join(dir, 'api.github.com/repos/thekevinscott/twilightfactory');
    mkdirSync(repo, { recursive: true });
    writeFileSync(
      path.join(repo, 'issues.json'),
      JSON.stringify({ number: 120, id: 5120, html_url: 'https://github.com/thekevinscott/twilightfactory/issues/120' }),
    );
    const { log } = await proxyRequests();
    const env = { ...runtime(), ...proxyEnv(dir, log) };
    const tf = command(gitRepo(), env);
    const filed = await tf('issue', 'create', '--title', 'A new issue', '--body', 'What it is.', '--label', 'icebox', '--json');
    expect(filed).toEqual({ number: 120, url: 'https://github.com/thekevinscott/twilightfactory/issues/120' });
    const posts = requestLog(log).filter(({ method }) => method === 'POST');
    expect(posts.map(({ url, body }) => ({ url, body: JSON.parse(body) }))).toEqual([
      { url: 'https://api.github.com/repos/thekevinscott/twilightfactory/issues', body: { title: 'A new issue', body: 'What it is.', labels: ['icebox'] } },
    ]);
  }, 90_000);
});
