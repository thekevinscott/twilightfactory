import { type ChildProcess, spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) { child.kill('SIGKILL'); }
});

// A `claude` on PATH that writes down where it ran, its flags and its prompt, then ends as an agent would,
// or with `work`, keeps working. Each file in the log is named for the process's pid.
const fakeClaude = (work = false) => {
  const bin = mkdtempSync(path.join(tmpdir(), 'tf-claude-'));
  const log = mkdtempSync(path.join(tmpdir(), 'tf-claude-log-'));
  writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\n{ pwd -P; printf '%s\\n' "$@"; echo '--- stdin'; cat; } > "${log}/$$"\n${work ? 'exec sleep 60\n' : ''}`);
  chmodSync(path.join(bin, 'claude'), 0o755);
  const pids = () => readdirSync(log).filter(file => readFileSync(path.join(log, file), 'utf8').includes('--- stdin\n')).map(Number);
  const sessions = () => readdirSync(log).map(file => readFileSync(path.join(log, file), 'utf8')).filter(text => text.includes('--- stdin\n') && !text.endsWith('--- stdin\n'));
  return { bin, pids, sessions };
};

const run = (fixture: string, bin: string, log?: string) => {
  const env = { ...process.env, ...proxyEnv(fixture, log), GH_TOKEN: 'gho_run_agents', TF_REFRESH_MS: '200', PATH: `${bin}:${process.env.PATH}` };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: 'ignore' });
  started.push(child);
  return child;
};

// The container has no init to reap orphans, so a killed process can stay a zombie.
const alive = (pid: number) => {
  try {
    return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.split(' ')[0] !== 'Z';
  } catch {
    return false;
  }
};

test('tf run starts the red fixer as a Claude Code session in its worktree', async () => {
  const claude = fakeClaude();
  const requests = await proxyRequests();
  run('red-fixer/red', claude.bin, requests.log);
  await expect.poll(() => claude.sessions().length, { timeout: 15_000 }).toBeGreaterThan(0);
  const [session] = claude.sessions();
  const [cwd] = session!.split('\n');
  expect(cwd).toMatch(/\/\.worktrees\/red-7$/);
  expect(session).toContain('--print');
  expect(session).toContain('You fix a red main branch.');
  expect(session).toMatch(/"mcpServers":\{"tf":.*"mcp"/);
  expect(session!.split('--- stdin\n')[1]).toContain('https://github.com/thekevinscott/twilightfactory/actions/runs/7');
});

// As with Pi's agents (#461): nothing has to find them later.
test('Its Claude Code agents end when tf run is killed with SIGKILL', async () => {
  const claude = fakeClaude(true);
  const requests = await proxyRequests();
  const tf = run('red-fixer/red', claude.bin, requests.log);
  await expect.poll(() => claude.pids().length, { timeout: 15_000 }).toBeGreaterThan(0);
  const [agent] = claude.pids();
  expect(alive(agent!)).toBe(true);
  tf.kill('SIGKILL');
  await expect.poll(() => alive(agent!), { timeout: 5000 }).toBe(false);
});

// The replies so far, one per line of stdout.
const mcp = (messages: object[]) => {
  const child = spawn(cli[0], [...cli.slice(1), 'mcp', gitRepo()], { stdio: ['pipe', 'pipe', 'ignore'] });
  started.push(child);
  let output = '';
  child.stdout!.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  child.stdin!.write(messages.map(message => `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`).join(''));
  return () => output.split('\n').filter(Boolean).map(line => JSON.parse(line) as { id: number; result: Record<string, unknown> });
};

test('tf mcp serves the tf_* tools to a Claude Code session', async () => {
  const replies = mcp([
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'spec', version: '0' } } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
  ]);
  await expect.poll(() => replies().length, { timeout: 10_000 }).toBe(2);
  const [initialized, listed] = replies().toSorted((a, b) => a.id - b.id);
  expect(initialized!.result).toMatchObject({ capabilities: { tools: {} }, serverInfo: { name: 'tf' } });
  const tools = (listed!.result.tools as { name: string; inputSchema: { type: string } }[]);
  expect(tools.map(tool => tool.name)).toEqual(expect.arrayContaining(['tf_issue_view', 'tf_pr_create', 'tf_pr_auto_merge', 'tf_run_logs']));
  expect(tools.find(tool => tool.name === 'tf_issue_view')!.inputSchema.type).toBe('object');
});

const hook = (command: string) =>
  new Promise<{ code: number | null; stderr: string }>(resolve => {
    const child = spawn(cli[0], [...cli.slice(1), 'hook'], { stdio: ['pipe', 'ignore', 'pipe'] });
    started.push(child);
    let stderr = '';
    child.stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    child.on('exit', code => resolve({ code, stderr }));
    child.stdin!.end(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }));
  });

test("tf hook refuses the gh CLI in a Claude Code session's Bash, and lets git through", async () => {
  const refused = await hook('gh pr list');
  expect(refused.code).toBe(2);
  expect(refused.stderr).toContain('tf_pr_view');
  expect((await hook('git push origin HEAD')).code).toBe(0);
});
