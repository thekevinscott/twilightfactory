/**
 * START_AGENT and STOP_AGENT are requests that tf's loop writes to its journal for the Claude Code mod to carry out (#805).
 * A start request names only its target and worktree, because journald splits long lines, so the mod fetches the prompt
 * itself (#817). These specs read the requests from `tf run`'s output (#2370).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const run = async (fixture: string, cwd: string) => {
  const { log } = await proxyRequests();
  const env = {
    ...process.env,
    ...proxyEnv(fixture, log),
    GH_TOKEN: 'gho_agent_requests',
    TF_REFRESH_MS: '200',
    TF_WATCH_MS: '200',
    XDG_RUNTIME_DIR: runtimeDir(),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  return () => output;
};

/**
 * The request is one journal line of JSON with the target, worktree, state file and the time of the target's last change.
 * The prompt stays out so the line stays short (#817). The last change is the latest comment that isn't tf's own, so a
 * tf comment doesn't count as new work.
 */
test.skip('START_AGENT asks the mod for a subagent for the target, with its worktree and seen, and no prompt', async () => {
  const cwd = realpathSync(gitRepo());
  const output = await run('agent-requests/start', cwd);
  await expect.poll(output, { timeout: 20_000, interval: 200 }).toMatch(/^agent: start /m);
  const line = output().match(/^agent: start .*\n/m)?.[0] ?? '';
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  expect(JSON.parse(line.slice('agent: start '.length))).toEqual({
    kind: 'issue',
    number: 12,
    dir,
    stateFile: path.join(dir, '.state', 'agent', 'agent.json'),
    seen: '2026-12-01T00:00:00Z',
  });
  expect(line.endsWith('\n')).toBe(true);
}, 40_000);

/** Subagents are named `issue #N` or `pr #N`, so the stop request names the one to end. An iceboxed issue's working agent gets one. */
test.skip('STOP_AGENT asks the mod to stop the subagent by name', async () => {
  const cwd = realpathSync(gitRepo());
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  execFileSync('git', ['worktree', 'add', '-q', dir, '-b', 'issue-12'], { cwd });
  const stateFile = path.join(dir, '.state', 'agent', 'agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(path.join(dir, '.state', '.gitignore'), '*\n');
  writeFileSync(stateFile, JSON.stringify({ state: 'working', tries: 1, pid: process.pid }));
  const output = await run('agent-requests/stop', cwd);
  await expect.poll(output, { timeout: 20_000, interval: 200 }).toMatch(/^agent: stop /m);
  expect(output().match(/^agent: stop .*\n/m)?.[0]).toBe('agent: stop {"name":"issue #12"}\n');
  await expect.poll(() => JSON.parse(readFileSync(stateFile, 'utf8')).state, { timeout: 10_000, interval: 200 }).toBe('stopped');
}, 40_000);
