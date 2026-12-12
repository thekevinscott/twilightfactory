/**
 * How tf decides an issue's agent is still alive: by its subagent's transcript, not the session's agent list (#1056, #1060).
 */
import { execFileSync } from 'node:child_process';
import { cpSync, createWriteStream, globSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect, onTestFinished, vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * "Agent process alive?" follows the subagent's own transcript. A quiet transcript drops the pid so tf restarts the agent;
 * a fresh one keeps it, whether or not the session lists the subagent (#1056, #1060).
 */
test.skip("A working state file loses its pid once its subagent's transcript is quiet past TF_HUNG_MS, and keeps it while the transcript is fresh, listed or not", async ({
  terminal,
}) => {
  const { log, next } = await proxyRequests();
  const cwd = gitRepo();
  cpSync(path.join(root, '.claude/hooks'), path.join(cwd, '.claude/hooks'), { recursive: true });
  writeFileSync(path.join(cwd, '.claude/settings.json'), JSON.stringify({ permissions: { defaultMode: 'default', allow: [] } }));
  const worktree = (issue: number) => {
    const dir = path.join(cwd, `.worktrees/issue-${issue}`);
    execFileSync('git', ['worktree', 'add', '-q', dir, '-b', `issue-${issue}`, 'origin/main'], { cwd });
    const stateFile = path.join(dir, '.state/agent/agent.json');
    mkdirSync(path.dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, JSON.stringify({ state: 'not-started', tries: 1 }));
    return { dir, stateFile, readState: () => JSON.parse(readFileSync(stateFile, 'utf8')) };
  };
  const live = worktree(91);
  const quiet = worktree(92);
  const fresh = worktree(93);
  const fifo = path.join(mkdtempSync(path.join(tmpdir(), 'tf-journal-')), 'journal');
  execFileSync('mkfifo', [fifo]);
  const journal = createWriteStream(fifo);
  onTestFinished(() => {
    journal.end();
  });
  // The fixture's model has the agent list files once, then never answers, so the agent stays live through the spec. A shell command would need a permission check that can ask under load (#2046).
  const env = { ...proxyEnv('tf-mod/agent-request-stop', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: fifo, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  startClaude(terminal, { mod, env, cols: 160, cwd });
  journal.write(`agent: start ${JSON.stringify({ kind: 'issue', number: 91, dir: live.dir, stateFile: live.stateFile })}\n`);
  await next(({ url, body }) => url.includes('/v1/messages') && body.includes('Work on issue #91'));
  await vi.waitFor(() => expect(live.readState()).toMatchObject({ state: 'working', pid: expect.any(Number) }), { timeout: 20_000 });
  const { pid, agent } = live.readState();
  // The session keeps its subagents' transcripts beside each other; these two are of subagents it never ran.
  const transcript = await vi.waitFor(
    () => {
      const [found] = globSync(path.join(tmpdir(), `tf-claude-config-*/projects/*/*/subagents/agent-${agent}.jsonl`));
      if (!found) {
        throw new Error(`no transcript for ${agent}`);
      }
      return found;
    },
    { timeout: 20_000 },
  );
  writeFileSync(quiet.stateFile, JSON.stringify({ state: 'working', tries: 1, pid, agent: 'aquiet' }));
  writeFileSync(fresh.stateFile, JSON.stringify({ state: 'working', tries: 1, pid, agent: 'afresh' }));
  const subagent = (id: string, dir: string, number: number, at: number) => {
    const subagents = path.dirname(transcript);
    writeFileSync(path.join(subagents, `agent-${id}.meta.json`), JSON.stringify({ agentType: 'tf-worker', cwd: dir, description: `issue #${number}` }));
    writeFileSync(path.join(subagents, `agent-${id}.jsonl`), `${JSON.stringify({ type: 'user', agentId: id, timestamp: new Date(at).toISOString() })}\n`);
  };
  subagent('aquiet', quiet.dir, 92, Date.now() - 60 * 60_000);
  subagent('afresh', fresh.dir, 93, Date.now());
  await vi.waitFor(
    () => {
      const state = quiet.readState();
      expect(state).toMatchObject({ state: 'working', tries: 1, agent: 'aquiet' });
      expect(state.pid).toBeUndefined();
    },
    { timeout: 20_000 },
  );
  expect(fresh.readState()).toMatchObject({ state: 'working', tries: 1, pid, agent: 'afresh' });
  expect(live.readState()).toMatchObject({ state: 'working', pid, agent });
}, 60_000);
