/**
 * #1928, Kevin: "Markdown files in review should by default render as markdown." A review card shows a markdown file
 * rendered, with a toggle back to its line diff so changed lines can still be found. Diffs are read from the review
 * server with tf's loop running, and cards from the review site in a browser (#2370).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;

interface Line {
  kind: 'add' | 'del' | 'ctx';
  old: number | null;
  new: number | null;
  text: string;
}
interface DiffFile {
  path: string;
  hunks: { oldStart: number; newStart: number; lines: Line[] }[];
  lines: string[];
  markdown?: string;
}

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string, env: NodeJS.ProcessEnv = process.env) => {
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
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

const commitAs = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const flag = (cwd: string, hash: string, toml: string) => {
  const dir = path.join(cwd, '.tf', 'review', hash);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), toml);
};

/** The review diff renders a changed markdown file to HTML as it stands at the flag's commit; other files get none. */
test.skip("A flag's diff carries a markdown file's rendered HTML at the commit, and nothing for other files", async () => {
  const cwd = gitRepo();
  const git = (...args: string[]) => commitAs(cwd, ...args);
  writeFileSync(path.join(cwd, 'notes.md'), '# Guide\n');
  writeFileSync(path.join(cwd, 'a.ts'), 'a\n');
  git('add', 'notes.md', 'a.ts');
  git('commit', '-q', '-m', 'before');
  writeFileSync(path.join(cwd, 'notes.md'), '# Guide\n\nSome *words*.\n');
  writeFileSync(path.join(cwd, 'a.ts'), 'a2\n');
  git('commit', '-q', '-am', 'after');
  const commit = git('rev-parse', 'HEAD');
  flag(cwd, 'cccc', `target = "commit"\ncommit = "${commit}"\nlevel = 3\ncomment = "A shortcut."\n`);
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review_markdown' });
  const url = await serve(cwd, env);

  const { files } = (await (await fetch(`${url}api/reviews/cccc/diff`)).json()) as { files: DiffFile[] };
  const notes = files.find(file => file.path === 'notes.md');
  expect(notes?.markdown ?? '').toMatch(/<h1[^>]*>Guide<\/h1>/);
  expect(notes?.markdown ?? '').toMatch(/<em>words<\/em>/);
  expect(files.find(file => file.path === 'a.ts')).not.toHaveProperty('markdown');
}, 60_000);

/** The card shows the rendered markdown in place of its diff lines, with a button to switch to the line diff. */
test.skip('A review card renders a markdown file by default, and a toggle shows its line diff', async () => {
  const review = {
    hash: 'cccc',
    target: 'commit',
    commit: 'abcdef12',
    file: null,
    line: null,
    level: 3,
    html: '<p>A shortcut.</p>',
    source: 'issue #1928',
    created: null,
    images: [],
    reviewed: false,
    reviewedBy: null,
    reviewedOn: null,
    pending: false,
  };
  const file: DiffFile = {
    path: 'notes.md',
    hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: 'add', old: null, new: 1, text: 'Some *words*.' }] }],
    lines: ['Some *words*.'],
    markdown: '<p>Some <em>words</em>.</p>',
  };
  // tf's loop is stubbed at the browser: /api/reviews lists this flag, and its diff is the one file.
  const url = await serve(gitRepo());
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/pane*', route =>
    route.fulfill(json({ state: { builtAt: new Date().toISOString(), main: { state: 'STOP' }, issues: [] }, settings: {}, agents: [] })),
  );
  await page.route('**/api/reviews', route => route.fulfill(json([review])));
  await page.route('**/api/reviews/*/diff', route => route.fulfill(json({ files: [file], merge: null })));
  await page.goto(url);
  const drawn = () => page.locator('#reviews').innerHTML();

  // A commit flag's card keeps its diff in its collapsed evidence (#2586), and to the flagged lines until expanded (#1950).
  await page.locator('#reviews summary', { hasText: /evidence/i }).click({ timeout: WAIT_MS });
  await page.locator('#reviews [data-full]').click({ timeout: WAIT_MS });
  await page.locator('#reviews [data-view]').waitFor({ timeout: WAIT_MS });
  const rendered = await drawn();
  expect(rendered).toMatch(/<article class="markdown">\s*<p>Some <em>words<\/em>.<\/p>/);
  expect(rendered).not.toMatch(/<tr class="add"/);
  expect(rendered).toMatch(/<button[^>]*data-view="diff"[^>]*data-file="0"/);

  await page.locator('#reviews').getByRole('button', { name: 'Diff', exact: true }).click();
  await page.locator('#reviews').getByRole('button', { name: 'Rendered', exact: true }).waitFor({ timeout: WAIT_MS });
  const diff = await drawn();
  expect(diff).toMatch(/<tr class="add"[^>]*>[\s\S]*?Some \*words\*\./);
  expect(diff).not.toMatch(/<article class="markdown">/);
  expect(diff).toMatch(/<button[^>]*data-view="markdown"[^>]*data-file="0"/);
}, 60_000);
