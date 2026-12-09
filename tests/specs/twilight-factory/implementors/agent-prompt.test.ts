/**
 * The mod builds an agent's prompt from the target's kind and number, as `tf prompt <kind> <number>` (#817). These specs
 * check what goes into it, through the running loop and the command alone (#2370).
 */
import { type ChildProcess, execFile, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { afterEach, describe, expect, test } from 'vitest';
import { stubBin } from '../../../claude-code.ts';

const FIXTURE = 'agent-prompt';
const slow = { TF_WATCH_MS: '600000', TF_REFRESH_MS: '600000', TF_POLL_MS: '600000' };

const answered = async (ready: () => boolean, tries = 150): Promise<void> => {
  if (tries === 0 || ready()) {
    return;
  }
  await sleep(100);
  return answered(ready, tries - 1);
};

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

// Each test starts its own loop on the fixture, as run/prompt-no-reads.test.ts does, and asks it for one prompt.
const prompt = async (kind: 'issue' | 'pr', number: number) => {
  const { log: loopLog } = await proxyRequests();
  const { log: commandLog } = await proxyRequests();
  const cwd = gitRepo();
  const shared = {
    ...process.env,
    ...slow,
    GH_TOKEN: 'gho_agent_prompt',
    PATH: `${stubBin()}:${process.env.PATH}`,
    XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')),
  };
  started.push(spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env: { ...shared, ...proxyEnv(FIXTURE, loopLog) }, stdio: 'ignore' }));
  const env = { ...shared, ...proxyEnv(FIXTURE, commandLog) };
  await answered(() => spawnSync(cli[0], [...cli.slice(1), 'active', '--json'], { cwd, env }).status === 0);
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'prompt', kind, String(number)], { cwd, env, encoding: 'utf8' });
  return stdout;
};

/** What an issue's or a pull request's agent is told about its target (#817). */
describe('The target', () => {
  /** The agent starts with the issue's title, body and comment thread, so it works from what Kevin wrote and not a summary. */
  test("An issue's prompt carries the issue and its comments", async () => {
    const text = await prompt('issue', 12);
    expect(text).toContain('Work on issue #12: Fix the thing');
    expect(text).toContain('The widget breaks.');
    expect(text).toContain('A long thread');
  }, 60_000);

  /** A pull request's agent learns its URL and head branch, so it pushes to the right place, plus the thread it should act on. */
  test("A pull request's prompt names its branches and carries its comments", async () => {
    const text = await prompt('pr', 40);
    expect(text).toContain('You work on pull request #40 (https://github.com/thekevinscott/twilightfactory/pull/40)');
    expect(text).toContain('`fix-thing`');
    expect(text).toContain('A long thread');
  }, 60_000);

  /**
   * A new comment on a pull request starts its agent, but the loop's held answer for the PR's own comments can predate it
   * (#1797). The fixture's PR thread lacks the comment, which only the repository's recent comments hold, and the prompt
   * must still carry it.
   */
  test('A pull request agent started by a new comment gets that comment in its prompt', async () => {
    expect(await prompt('pr', 40)).toContain('Change the gate, please');
  }, 60_000);
});

/** Every agent checks its change against Kevin's decisions and writes that check into its hand-back (#1243). */
describe('Decisions', () => {
  /** An issue's agent writes its Decisions in the first commit body too, since tf opens the PR body with it. An override of Kevin's design must be flagged at level 0, and an empty section says `None`. */
  test("An issue's prompt asks for a Decisions section in the hand-back and the first commit body", async () => {
    const text = await prompt('issue', 12);
    expect(text).toContain('`Decisions:`');
    expect(text).toMatch(/Decisions:[^\n]*hand-back/);
    expect(text).toMatch(/Decisions:[^\n]*first commit/);
    expect(text).toMatch(/Decisions:[^\n]*`level = 0`/);
    expect(text).not.toContain('<FLAG:');
    expect(text).toMatch(/Decisions:[^\n]*`None`/);
  }, 60_000);

  /** A pull request's agent hands back the same Decisions check, so a fix on an open PR can't quietly undo a decision either. */
  test("A pull request's prompt asks for a Decisions section in the hand-back", async () => {
    const text = await prompt('pr', 40);
    expect(text).toMatch(/Decisions:[^\n]*hand-back/);
    expect(text).toMatch(/Decisions:[^\n]*`level = 0`/);
    expect(text).not.toContain('<FLAG:');
  }, 60_000);
});
