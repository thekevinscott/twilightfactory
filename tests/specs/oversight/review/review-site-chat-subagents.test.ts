/**
 * The review site's chat lists the session's subagents, as Claude Code's terminal does (#2641): each one's name, such
 * as `issue #9`, and what it is doing now, kept up to date while it runs. Kevin can open one to read its own messages,
 * and it leaves the list once it finishes. The chat reads them from the files Claude Code writes beside the session's
 * transcript, so tf stores nothing new.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { chatSession, sessionEnv } from './chat-session.ts';

const WAIT_MS = 15_000;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string, env: Record<string, string | undefined>) => {
  const child: ChildProcess = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  return new Promise<string>((resolve, reject) => {
    let out = '';
    child.stdout?.on('data', chunk => {
      out += String(chunk);
      if (out.includes('\n')) {
        resolve(out.split('\n')[0] ?? '');
      }
    });
    child.on('exit', code => reject(new Error(`review-server exited ${code} before printing a URL`)));
  });
};

// A subagent's transcript and meta file, where Claude Code keeps them: `<session>/subagents/` beside the session's
// transcript.
const subagent = (transcript: string, id: string, description: string) => {
  const folder = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents');
  mkdirSync(folder, { recursive: true });
  const meta = path.join(folder, `agent-${id}.meta.json`);
  const lines = path.join(folder, `agent-${id}.jsonl`);
  const write = (extra: Record<string, unknown>) =>
    writeFileSync(meta, JSON.stringify({ agentType: 'tf:tf-worker', cwd: '/work/issue-9', description, ...extra }));
  write({});
  const add = (entry: Record<string, unknown>) =>
    appendFileSync(lines, `${JSON.stringify({ isSidechain: true, agentId: id, timestamp: new Date().toISOString(), ...entry })}\n`);
  return {
    task: (text: string) => add({ type: 'user', message: { role: 'user', content: text } }),
    says: (text: string) => add({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } }),
    runs: (what: string, command: string) =>
      add({
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${command.length}`, name: 'Bash', input: { command, description: what } }] },
      }),
    finish: () => write({ finished: true }),
  };
};

/**
 * A running subagent named `issue #9` shows in the chat with its latest activity, which follows the agent as it moves
 * on. Opening it shows the agent's own messages. Once Claude Code marks it finished, it leaves the list.
 */
test.skip('The chat lists a running subagent with its latest activity, opens its messages, and drops it once it finishes', async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review', ...sessionEnv() });
  const session = chatSession(cwd, env, [{ role: 'user', text: 'Start issue 9.' }]);
  const agent = subagent(session.transcript, 'a9', 'issue #9');
  agent.task('Work on issue #9.');
  agent.says('Found the bug in chat.js.');
  agent.runs('Run the red spec', 'just test tests/specs/chat.test.ts');
  const url = await serve(cwd, env);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  onTestFinished(() => page.close());
  await page.goto(url);

  const chat = page.getByRole('complementary', { name: 'chat' });
  await chat.getByText('Start issue 9.').waitFor({ timeout: WAIT_MS });
  const agents = chat.getByRole('list', { name: 'agents' });
  const entry = agents.getByRole('listitem').filter({ hasText: 'issue #9' });
  await expect.poll(() => entry.textContent(), { timeout: WAIT_MS }).toContain('Run the red spec');

  agent.runs('Typecheck the package', 'just typecheck');
  await expect.poll(() => entry.textContent(), { timeout: WAIT_MS }).toContain('Typecheck the package');

  await entry.getByRole('button', { name: /issue #9/ }).click();
  await expect.poll(() => entry.textContent(), { timeout: WAIT_MS }).toContain('Found the bug in chat.js.');

  agent.finish();
  await expect.poll(() => agents.getByRole('listitem').filter({ hasText: 'issue #9' }).count(), { timeout: WAIT_MS }).toBe(0);
}, 60_000);
