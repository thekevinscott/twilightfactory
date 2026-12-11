/**
 * The analytics tab shows the tokens tf's agents spent this week, per day and per issue or pull request, as `tf throughput`
 * prints them (#3213). Both read Claude Code's own transcripts of each subagent, with nothing stored.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 20_000;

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

// A tf agent's transcript with one turn, as Claude Code lays it out under its config folder.
const transcript = (config: string, cwd: string, agent: string, description: string, at: string) => {
  const folder = path.join(config, 'projects', realpathSync(cwd).replace(/[^a-zA-Z0-9]/g, '-'), 'session-1', 'subagents');
  mkdirSync(folder, { recursive: true });
  const usage = { input_tokens: 1, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 1000 };
  writeFileSync(
    path.join(folder, `agent-${agent}.jsonl`),
    `${JSON.stringify({ type: 'assistant', timestamp: at, message: { id: agent, role: 'assistant', content: [], usage } })}\n`,
  );
  writeFileSync(path.join(folder, `agent-${agent}.meta.json`), JSON.stringify({ description }));
};

/** A tokens card beside the throughput table, one row per day and one per agent. */
describe("the tokens tf's agents spent on the analytics tab", () => {
  /** Yesterday the agents of issue #5 and pull request #9 each spent one turn: the day adds both up, and each agent shows its own. */
  test('Analytics shows the tokens agents spent per day and per issue or pull request', async () => {
    const cwd = gitRepo();
    const config = mkdtempSync(path.join(tmpdir(), 'tf-claude-'));
    const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    transcript(config, cwd, 'a1', 'issue #5', `${day}T10:00:00Z`);
    transcript(config, cwd, 'a2', 'pr #9', `${day}T11:00:00Z`);
    writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
    const env = startLoop(cwd, { ...process.env, ...proxyEnv('state/red'), GH_TOKEN: 'gho_review', CLAUDE_CONFIG_DIR: config });
    const url = await serve(cwd, env);
    const page = await browser.newPage();
    onTestFinished(() => page.close());
    await page.goto(new URL('/analytics/', url).href);

    const shown = (key: string) =>
      page
        .locator(`#analytics .tokens tr[data-${key}]`)
        .evaluateAll(
          (rows, name) =>
            rows.map(row => [(row as HTMLElement).getAttribute(`data-${name}`), ...[...row.querySelectorAll('[data-kind]')].map(cell => cell.textContent)]),
          key,
        );
    await expect.poll(() => shown('day'), { timeout: WAIT_MS }).toEqual([[day, '2', '20', '200', '2000']]);
    expect(await shown('agent')).toEqual([
      ['issue #5', '1', '10', '100', '1000'],
      ['pr #9', '1', '10', '100', '1000'],
    ]);
  }, 90_000);
});
