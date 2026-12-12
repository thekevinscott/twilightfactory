/**
 * tf's loop writes START_AGENT and STOP_AGENT to its journal; the mod carries them out with a tf-worker subagent and
 * writes the agent's state file from the subagent's lifecycle. The request names the issue; the mod fetches the prompt
 * with `tf prompt` (#805, #817).
 */
import { execFileSync } from 'node:child_process';
import { cpSync, createWriteStream, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect, onTestFinished, vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));

interface Request {
  url: string;
  body: string;
}

const isAgent = ({ url, body }: Request) => url.includes('/v1/messages') && body.includes('Work on issue #91');

// A repo with the tf-worker agent type and an issue worktree whose state file tf's CREATE_WORKTREE wrote. The journal
// is a pipe the spec keeps open, so it can write a line at any time.
const start = async (terminal: Parameters<typeof startClaude>[0], fixture: string) => {
  const requests = await proxyRequests();
  const cwd = gitRepo();
  cpSync(path.join(root, '.claude/hooks'), path.join(cwd, '.claude/hooks'), { recursive: true });
  writeFileSync(path.join(cwd, '.claude/settings.json'), JSON.stringify({ permissions: { defaultMode: 'default', allow: [] } }));
  const dir = path.join(cwd, '.worktrees/issue-91');
  execFileSync('git', ['worktree', 'add', '-q', dir, '-b', 'issue-91', 'origin/main'], { cwd });
  const stateFile = path.join(dir, '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'not-started', tries: 1 }));
  const fifo = path.join(mkdtempSync(path.join(tmpdir(), 'tf-journal-')), 'journal');
  execFileSync('mkfifo', [fifo]);
  const journal = createWriteStream(fifo);
  onTestFinished(() => {
    journal.end();
  });
  const env = { ...proxyEnv(fixture, requests.log), GH_TOKEN: 'gho_mod', TF_JOURNAL: fifo, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  startClaude(terminal, { mod, env, cols: 160, cwd });
  const request = { kind: 'issue', number: 91, dir, stateFile, seen: '2026-12-01T00:00:00Z' };
  journal.write(`agent: start ${JSON.stringify(request)}\n`);
  const readState = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  return { ...requests, journal, readState };
};

/**
 * The subagent gets the issue's title, body and tf-worker's brief, and its answer is what marks the state file
 * complete, so tf can deliver.
 */
test.skip('A start request runs a tf-worker subagent on the prompt and marks the state file complete when it answers', async ({ terminal }) => {
  const { next, readState } = await start(terminal, 'tf-mod/agent-request');
  const { body } = await next(isAgent);
  expect(body).toContain('Work on issue #91: Fix the thing');
  expect(body).toContain('The widget breaks on empty input.');
  // tf-worker's brief, which holds the machine's contract.
  expect(body).toContain('comment.md');
  await vi.waitFor(() => expect(readState()).toMatchObject({ state: 'complete', tries: 1, seen: '2026-12-01T00:00:00Z' }), { timeout: 20_000 });
}, 60_000);

/** A stopped agent drops its pid but keeps the working state, so tf sees no live agent and can start one again. */
test.skip('A stop request stops the subagent, which leaves the state working with no live agent', async ({ terminal }) => {
  const { next, journal, readState } = await start(terminal, 'tf-mod/agent-request-stop');
  await next(isAgent);
  await vi.waitFor(() => expect(readState()).toMatchObject({ state: 'working', pid: expect.any(Number) }), { timeout: 20_000 });
  journal.write(`agent: stop ${JSON.stringify({ name: 'issue #91' })}\n`);
  await vi.waitFor(
    () => {
      const state = readState();
      expect(state).toMatchObject({ state: 'working', tries: 1 });
      expect(state.pid).toBeUndefined();
    },
    { timeout: 20_000 },
  );
}, 60_000);

/**
 * A subagent stopped while its first model request is still out drops its pid the same way, so tf doesn't keep
 * seeing a stopped agent as running (#2068).
 */
test.skip('A stop request before the subagent hears back from the model still drops its pid', async ({ terminal }) => {
  const { journal, readState } = await start(terminal, 'tf-mod/agent-request-stop-unanswered');
  // No `next(isAgent)`: the proxy's `next` resolves only once a request is answered, and this one never is.
  await vi.waitFor(() => expect(readState()).toMatchObject({ state: 'working', pid: expect.any(Number) }), { timeout: 20_000 });
  journal.write(`agent: stop ${JSON.stringify({ name: 'issue #91' })}\n`);
  await vi.waitFor(
    () => {
      const state = readState();
      expect(state).toMatchObject({ state: 'working', tries: 1 });
      expect(state.pid).toBeUndefined();
    },
    { timeout: 20_000 },
  );
}, 60_000);
