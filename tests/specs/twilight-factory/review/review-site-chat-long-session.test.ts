/**
 * The review site's chat shows the Claude Code session that runs tf's mod (#2172), and a real session's transcript
 * runs to tens of thousands of lines and tens of megabytes. On a long one the chat stopped at a turn from days ago
 * instead of its latest (#2214). These specs open the page on a transcript of that size, built from the line types
 * Claude Code writes: tool calls, tool results, images, summaries and compaction.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { chatSession, sessionEnv } from './chat-session.ts';

const WAIT_MS = 15_000;
const EXCHANGES = 1500;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const OUTPUT = 'x'.repeat(30_000);
const IMAGE = 'A'.repeat(100_000);

// One exchange as Claude Code writes it: Kevin's prompt, its bookkeeping lines, a tool call and its result, and the answer.
const exchange = (n: number) => {
  const tool = `toolu_${n}`;
  const lines: object[] = [
    { type: 'file-history-snapshot', messageId: `m${n}`, snapshot: { trackedFileBackups: {} } },
    { type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: `Turn ${n} asks.` } },
    { type: 'user', isMeta: true, message: { role: 'user', content: '<command-name>/clear</command-name>' } },
    { type: 'attachment', attachment: { type: 'hook_success', content: 'ok' } },
    { type: 'api-request-blob', message: { content: [{ type: 'text', text: OUTPUT.slice(0, 500) }] } },
    { type: 'api-request', request: { model: 'claude-opus-5-5' } },
    { type: 'progress', data: { type: 'hook_progress' } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Reading.' }] } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: tool, name: 'Bash', input: { command: 'ls' } }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: OUTPUT }] } },
    { type: 'assistant', isSidechain: true, message: { role: 'assistant', content: [{ type: 'text', text: `Subagent ${n}.` }] } },
    { type: 'tools-used', tools: ['Bash'] },
    { type: 'data-flow-records', records: [] },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `Turn ${n} answers.` }] } },
    { type: 'system', subtype: 'turn_duration', durationMs: 1000 },
    { type: 'last-prompt', lastPrompt: `Turn ${n} asks.` },
    { type: 'ai-title', title: 'A long session' },
    { type: 'mode', mode: 'default' },
  ];
  if (n % 10 === 0) {
    lines.push({
      type: 'user',
      origin: { kind: 'human' },
      message: {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: IMAGE } },
          { type: 'text', text: `Screenshot ${n}.` },
        ],
      },
    });
  }
  if (n % 500 === 499) {
    lines.push(
      { type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: { trigger: 'auto' } },
      { type: 'user', isCompactSummary: true, message: { role: 'user', content: `Summary up to turn ${n}.` } },
      { type: 'summary', summary: 'A long session', leafUuid: `u${n}` },
    );
  }
  return lines.map(line => `${JSON.stringify(line)}\n`).join('');
};

const longTranscript = () => Array.from({ length: EXCHANGES }, (_, n) => exchange(n)).join('');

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

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const openSite = async () => {
  const cwd = gitRepo();
  const dir = path.join(cwd, '.tf', 'review', 'aaaa');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), 'target = "pr"\nlevel = 0\ncomment = "Changes a machine."\nsource = "issue #2214"\n');
  git(cwd, 'add', '.tf');
  git(cwd, 'commit', '-q', '-m', 'flags');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review', ...sessionEnv() });
  const session = chatSession(cwd, env, [], longTranscript());
  const url = await serve(cwd, env);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  onTestFinished(() => page.close());
  await page.goto(url);
  await page.locator('article.card', { hasText: 'Changes a machine.' }).waitFor({ timeout: WAIT_MS });
  return { page, session };
};

/**
 * Opened on a long session, the chat shows its latest turn, scrolled into view, and keeps following: a turn added
 * after the page opened shows too. It shows the recent turns rather than the whole session, so opening the page never
 * sends megabytes of transcript: the session's first turn is not on the page.
 */
test('The chat opened on a long session shows its latest turn and follows new ones, without the whole transcript', async () => {
  const { page, session } = await openSite();
  const chat = page.getByRole('complementary', { name: 'chat' });
  await chat.getByRole('textbox').waitFor({ timeout: WAIT_MS });

  const latest = chat.getByText(`Turn ${EXCHANGES - 1} answers.`, { exact: true });
  await latest.waitFor({ timeout: WAIT_MS });
  await expect.poll(() => chat.locator('.chat-log').evaluate(log => log.scrollHeight - log.scrollTop - log.clientHeight), { timeout: WAIT_MS }).toBeLessThan(2);
  expect(await chat.getByText('Turn 0 asks.', { exact: true }).count()).toBe(0);

  session.say('user', 'A turn after the page opened.');
  await chat.getByText('A turn after the page opened.', { exact: true }).waitFor({ timeout: WAIT_MS });
}, 120_000);
