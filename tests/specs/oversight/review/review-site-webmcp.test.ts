/**
 * The review site is a WebMCP server: the page registers its actions and reads as tools on `navigator.modelContext`,
 * so an agent Kevin chats with, in the site's chat or in a browser it drives, can read what the page shows and act on
 * it for him (#3248). Each tool acts through the same /api endpoints the buttons use, so it gets the same answers.
 * Chromium has no WebMCP yet, so the spec stands in a `navigator.modelContext` that keeps what the page registers, and
 * calls the tools as an agent would. Run against a review server that reads through tf's loop, with GitHub faked.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;
const HASHES = ['aaa1', 'bbb2'];

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// A checkout whose origin/main holds two unreviewed flags, pushing to a bare origin, as Mark reviewed needs.
const checkout = () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.git', 'info', 'exclude'), '.twilightfactory.toml\n.twilightfactory/\n');
  for (const hash of HASHES) {
    const dir = path.join(cwd, '.tf', 'review', hash);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, 'comment.toml'),
      `target = "pr"\ncommit = "abc1234"\nlevel = 1\ncomment = "Flag ${hash}."\nsource = "issue #3248"\ncreated = 2026-12-11T11:30:00Z\n`,
    );
  }
  git(cwd, 'add', '.tf');
  git(cwd, 'commit', '-q', '-m', 'flags');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const bare = mkdtempSync(path.join(tmpdir(), 'tf-review-origin-'));
  execFileSync('git', ['init', '-q', '--bare', bare]);
  git(cwd, 'config', 'remote.origin.pushurl', bare);
  return cwd;
};

const serve = async (cwd: string) => {
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review' });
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

// A stand-in for the browser's WebMCP: it keeps every tool the page registers, by name.
const MODEL_CONTEXT = `(() => {
  const tools = {};
  globalThis.webmcpTools = tools;
  const modelContext = {
    registerTool: tool => {
      tools[tool.name] = tool;
      return { unregister: () => delete tools[tool.name] };
    },
    unregisterTool: name => delete tools[name],
    provideContext: ({ tools: all = [] } = {}) => {
      for (const tool of all) tools[tool.name] = tool;
    },
    clearContext: () => {
      for (const name of Object.keys(tools)) delete tools[name];
    },
  };
  Object.defineProperty(navigator, 'modelContext', { value: modelContext, configurable: true });
})()`;

interface Described {
  name: string;
  description: unknown;
  schema: unknown;
}

const openSite = async () => {
  const url = await serve(checkout());
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  onTestFinished(() => page.close());
  await page.addInitScript(MODEL_CONTEXT);
  const posts: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST') {
      posts.push(new URL(request.url()).pathname);
    }
  });
  await page.goto(url);
  return { url, page, posts };
};

const registered = (page: Page) =>
  page.evaluate(() =>
    Object.values((globalThis as unknown as { webmcpTools: Record<string, { name: string; description: unknown; inputSchema: unknown }> }).webmcpTools).map(
      tool => ({ name: tool.name, description: tool.description, schema: tool.inputSchema }),
    ),
  ) as Promise<Described[]>;

// Calls a tool as an agent would, and reads the JSON in its text answer.
const call = async (page: Page, name: string, input: object = {}) => {
  const answer = (await page.evaluate(
    async ([tool, args]) =>
      (globalThis as unknown as { webmcpTools: Record<string, { execute: (input: unknown) => Promise<unknown> }> }).webmcpTools[tool as string]?.execute(args),
    [name, input] as const,
  )) as { content?: { type: string; text: string }[]; isError?: boolean } | undefined;
  const text = answer?.content?.find(part => part.type === 'text')?.text ?? 'null';
  return { isError: answer?.isError === true, body: JSON.parse(text) as unknown };
};

const TOOLS = [
  'read_pane',
  'read_system',
  'read_analytics',
  'list_review_flags',
  'read_issue',
  'read_settings',
  'list_scheduled_agents',
  'open_tab',
  'open_issue',
  'show_review_flag',
  'start_train',
  'start_agent',
  'close_issue',
  'mark_reviewed',
  'file_issue_from_flag',
  'release',
  'start_main_run',
  'change_setting',
  'run_scheduled_agent',
];

/** Kevin, #3248: "let's make the review site web-mcp so that when I'm chatting, an agent can manipulate it for me." */
describe('The review site as a WebMCP server', () => {
  /** Every action and read the site offers is a tool an agent can find, with a plain description and an input schema. */
  test('The page registers each of its actions and reads as a WebMCP tool with a description and an input schema', async () => {
    const { page } = await openSite();
    await expect.poll(async () => (await registered(page)).map(({ name }) => name).sort(), { timeout: WAIT_MS }).toEqual([...TOOLS].sort());
    const tools = await registered(page);
    for (const { name, description, schema } of tools) {
      expect(typeof description === 'string' && description.length > 0, name).toBe(true);
      expect(schema, name).toMatchObject({ type: 'object' });
    }
  }, 60_000);

  /** A read tool answers what the review tab shows, and a write tool acts through the button's own endpoint. */
  test('list_review_flags names the flags, and mark_reviewed marks one through the endpoint Mark reviewed uses', async () => {
    const { url, page, posts } = await openSite();
    await expect.poll(async () => (await registered(page)).length, { timeout: WAIT_MS }).toBeGreaterThan(0);

    const listed = await call(page, 'list_review_flags');
    expect((listed.body as { hash: string }[]).map(({ hash }) => hash).sort()).toEqual(HASHES);

    const marked = await call(page, 'mark_reviewed', { hashes: ['aaa1'] });
    expect(marked.isError).toBe(false);
    expect(posts).toContain('/api/reviews/aaa1/reviewed');
    const pending = ((await (await fetch(`${url}api/reviews`)).json()) as { hash: string; pending: boolean }[])
      .filter(row => row.pending)
      .map(({ hash }) => hash);
    expect(pending).toEqual(['aaa1']);
  }, 60_000);

  /** A tool can also move the page, so Kevin sees what the agent acted on. */
  test('open_tab switches the page to the tab it names', async () => {
    const { page } = await openSite();
    await expect.poll(async () => (await registered(page)).length, { timeout: WAIT_MS }).toBeGreaterThan(0);

    await call(page, 'open_tab', { tab: 'system' });

    await expect.poll(() => page.locator('nav.pages a[aria-current="page"]').textContent(), { timeout: WAIT_MS }).toBe('system');
    expect(new URL(page.url()).pathname).toBe('/system/');
  }, 60_000);
});
