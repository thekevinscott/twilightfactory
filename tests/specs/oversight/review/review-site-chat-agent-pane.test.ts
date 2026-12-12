/**
 * Kevin can drag a subagent out of the review site's agent list, to the right of the chat, to open its chat in a pane
 * of its own beside the chat (#2923). The pane follows the agent's messages as it works, resizes from its right border,
 * and collapsing it puts the agent back in the list.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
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
  writeFileSync(path.join(folder, `agent-${id}.meta.json`), JSON.stringify({ agentType: 'tf:tf-worker', cwd: '/work/issue-9', description }));
  const add = (entry: Record<string, unknown>) =>
    appendFileSync(
      path.join(folder, `agent-${id}.jsonl`),
      `${JSON.stringify({ isSidechain: true, agentId: id, timestamp: new Date().toISOString(), ...entry })}\n`,
    );
  return {
    task: (text: string) => add({ type: 'user', message: { role: 'user', content: text } }),
    says: (text: string) => add({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } }),
  };
};

/** Presses at the middle of `from`, moves to `x` with the mouse held, and lets go, as Kevin would. */
const dragTo = async (page: Page, from: { x: number; y: number; width: number; height: number } | null, x: number) => {
  if (!from) {
    throw new Error('nothing to drag');
  }
  const y = from.y + from.height / 2;
  await page.mouse.move(from.x + from.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 8 });
  await page.mouse.up();
};

/**
 * Dragging `issue #9` from the list to the right of the chat opens a pane with its messages and takes it out of the
 * list. The pane shows a message the agent writes after it opened, its border resizes it, and collapsing it puts the
 * agent back in the list.
 */
test.skip('An agent dragged out of the list opens its chat in a resizable pane, and collapsing the pane puts it back', async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review', ...sessionEnv() });
  const session = chatSession(cwd, env, [{ role: 'user', text: 'Start issue 9.' }]);
  const agent = subagent(session.transcript, 'a9', 'issue #9');
  agent.task('Work on issue #9.');
  agent.says('Found the bug in chat.js.');
  const url = await serve(cwd, env);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  onTestFinished(() => page.close());
  await page.goto(url);

  const chat = page.getByRole('complementary', { name: 'chat' });
  const agents = chat.getByRole('list', { name: 'agents' });
  const entry = agents.getByRole('listitem').filter({ hasText: 'issue #9' });
  await entry.waitFor({ timeout: WAIT_MS });
  const chatBox = await chat.boundingBox();
  if (!chatBox) {
    throw new Error('the chat is not drawn');
  }

  await dragTo(page, await entry.getByRole('button', { name: /issue #9/ }).boundingBox(), chatBox.x + chatBox.width + 200);
  const pane = page.getByRole('region', { name: 'issue #9', exact: true });
  await pane.getByText('Found the bug in chat.js.').waitFor({ timeout: WAIT_MS });
  expect(await agents.getByRole('listitem').filter({ hasText: 'issue #9' }).count()).toBe(0);

  agent.says('Fixed the bug.');
  await pane.getByText('Fixed the bug.').waitFor({ timeout: WAIT_MS });

  const before = await pane.boundingBox();
  if (!before) {
    throw new Error('the agent pane is not drawn');
  }
  await dragTo(page, await page.getByRole('separator', { name: 'Resize issue #9' }).boundingBox(), before.x + 500);
  await expect.poll(async () => Math.abs(((await pane.boundingBox())?.width ?? 0) - 500), { timeout: WAIT_MS }).toBeLessThan(12);

  await pane.getByRole('button', { name: 'Collapse issue #9' }).click();
  await pane.waitFor({ state: 'detached', timeout: WAIT_MS });
  await entry.waitFor({ timeout: WAIT_MS });
}, 60_000);
