/**
 * A review card says plainly what it targets: the pull request, the commit or the file, each linked to GitHub (#1503).
 * Cards are read from the review site in a browser, and listed review files from the review server with tf's loop
 * running (#2370).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;
const REPO = 'thekevinscott/twilightfactory';
const SHA = `4be0c3e${'0'.repeat(33)}`;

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

const flag = (extra: Record<string, unknown>) => ({
  hash: 'abcd1234',
  target: 'pr',
  commit: SHA,
  file: null,
  line: null,
  level: 0,
  html: '<p>Changes a machine.</p>',
  source: 'issue #1489',
  created: '2026-12-08T02:12:00.000Z',
  images: [],
  reviewed: false,
  reviewedBy: null,
  reviewedOn: null,
  pending: false,
  repo: REPO,
  pr: null,
  subject: null,
  ...extra,
});

// The review site's card for `flagged`, with tf's loop stubbed at the browser: /api/reviews lists only it, and it has
// no diff or merged pull request to read.
const cardOf = async (flagged: Record<string, unknown>) => {
  const url = await serve(gitRepo());
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/pane*', route =>
    route.fulfill(json({ state: { builtAt: new Date().toISOString(), main: { state: 'STOP' }, issues: [] }, settings: {}, agents: [] })),
  );
  await page.route('**/api/reviews', route => route.fulfill(json([flagged])));
  await page.route('**/api/reviews/*/diff', route => route.fulfill(json({ files: [], merge: null })));
  await page.route('**/api/reviews/*/pull-request', route => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
  await page.goto(url);
  await page.locator('#reviews article.card').waitFor({ timeout: WAIT_MS });
  return page.locator('#reviews').innerHTML();
};

/**
 * Kevin reads a card without opening the TOML, so the target shows as a GitHub link with its number, subject or path,
 * and the old "target" row is gone. Subjects are escaped so commit text can't inject markup.
 */
test('A review card names its pull request, commit or file and links each to GitHub, with source and commit linked too', async () => {
  const pr = await cardOf(flag({ target: 'pr', pr: { number: 1490, title: 'Card says what it targets' }, subject: 'Add the spec' }));
  expect(pr).toContain(`href="https://github.com/${REPO}/pull/1490"`);
  expect(pr).toContain('#1490');
  expect(pr).toContain('Card says what it targets');
  expect(pr).toContain(`href="https://github.com/${REPO}/issues/1489"`);
  expect(pr).toContain(`href="https://github.com/${REPO}/commit/${SHA}"`);
  expect(pr).not.toMatch(/<dt>target<\/dt>/);

  const commit = await cardOf(flag({ target: 'commit', subject: 'Fix the <pane> & more' }));
  expect(commit).toMatch(new RegExp(`<a [^>]*href="https://github.com/${REPO}/commit/${SHA}"[^>]*>[^<]*Fix the &lt;pane&gt; &amp; more`));

  const file = await cardOf(flag({ target: 'file', file: 'packages/twilight-factory/src/tests-due.ts', line: 14, source: 'pr #77' }));
  expect(file).toContain(`href="https://github.com/${REPO}/blob/${SHA}/packages/twilight-factory/src/tests-due.ts#L14"`);
  expect(file).toContain('packages/twilight-factory/src/tests-due.ts:14');
  expect(file).toContain(`href="https://github.com/${REPO}/pull/77"`);
}, 90_000);

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const review = (cwd: string, hash: string, target: string, commit: string) => {
  const dir = path.join(cwd, '.tf', 'review', hash);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, 'comment.toml'),
    `target = "${target}"\ncommit = "${commit}"\nlevel = 2\ncomment = "A guess."\nsource = "issue #1"\ncreated = 2026-12-07T11:30:00Z\n`,
  );
};

/**
 * The card gets its pull request number and title from the merge commit that brought the flagged commit into main. A
 * commit no merge reached gets no subject and no pull request.
 */
test('Listed review files carry the repository, the commit subject and the pull request that merged the commit', async () => {
  const cwd = gitRepo(REPO);
  git(cwd, 'checkout', '-q', '-b', 'issue-12');
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'Add the failing spec');
  const first = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'checkout', '-q', 'main');
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'Other work');
  git(cwd, 'merge', '-q', '--no-ff', 'issue-12', '-m', 'Merge pull request #12 from someone/issue-12', '-m', 'Say what the card targets');
  review(cwd, 'aaaa', 'pr', first);
  review(cwd, 'bbbb', 'commit', first);
  review(cwd, 'cccc', 'pr', '0000000000000000000000000000000000000000');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review_target' });
  const url = await serve(cwd, env);

  const rows = (await (await fetch(`${url}api/reviews`)).json()) as Record<string, unknown>[];
  const byHash = Object.fromEntries(rows.map(row => [row.hash, row]));
  expect(byHash.aaaa).toMatchObject({ repo: REPO, subject: 'Add the failing spec', pr: { number: 12, title: 'Say what the card targets' } });
  expect(byHash.bbbb).toMatchObject({ repo: REPO, subject: 'Add the failing spec' });
  expect(byHash.cccc).toMatchObject({ repo: REPO, subject: null, pr: null });
}, 60_000);
