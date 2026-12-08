import { execFileSync } from 'node:child_process';
import { cpSync, createWriteStream, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect, onTestFinished, vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

// #1687: a start request that asks to resume, as tf sends for a red issue and its run-ci PR, continues the agent the
// state file names, with its context, instead of starting a fresh one.

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));
const root = fileURLToPath(new URL('../../../', import.meta.url));

const isAgent = ({ url, body }: { url: string; body: string }) => url.includes('/v1/messages') && body.includes('Work on issue #91');

const assistantTexts = (body: string) =>
  (JSON.parse(body) as { messages: { role: string; content: string | { type: string; text?: string }[] }[] }).messages
    .filter(({ role }) => role === 'assistant')
    .flatMap(({ content }) => (typeof content === 'string' ? [content] : content.map(block => block.text ?? '')));

test('A resume request continues the previous agent with its context', async ({ terminal }) => {
  const { log, next } = await proxyRequests();
  const cwd = gitRepo();
  cpSync(path.join(root, '.claude/hooks'), path.join(cwd, '.claude/hooks'), { recursive: true });
  writeFileSync(path.join(cwd, '.claude/settings.json'), JSON.stringify({ permissions: { defaultMode: 'default', allow: ['Bash(node:*)'] } }));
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
  const env = { ...proxyEnv('tf-mod/agent-request', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: fifo, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  startClaude(terminal, { mod, env, cols: 160, cwd });
  const readState = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  const request = { kind: 'issue', number: 91, dir, stateFile, resume: true };

  journal.write(`agent: start ${JSON.stringify(request)}\n`);
  const first = await next(isAgent);
  await vi.waitFor(() => expect(readState()).toMatchObject({ state: 'complete', agent: expect.any(String) }), { timeout: 20_000 });
  const { agent } = readState();

  journal.write(`agent: start ${JSON.stringify(request)}\n`);
  // next resolves on the first match it has seen, so the second start's request is one other than the first.
  const { body } = await next(sent => isAgent(sent) && sent !== first);
  expect(assistantTexts(body)).toContain('Done.');
  await vi.waitFor(() => expect(readState()).toMatchObject({ state: 'complete', agent }), { timeout: 20_000 });
}, 60_000);
