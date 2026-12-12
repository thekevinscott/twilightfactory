/**
 * A card with `target = "pr"` shows its pull request's body as markdown, with its images inline: GitHub's attachments
 * and the ones in the review file's own folder (#1507).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { storePullRequest } from './pull-request-store.ts';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);
type Card = (review: Record<string, unknown>, pullRequest?: Record<string, unknown>) => string;
const loadCard = async () => ((await import(new URL('card.js', site).href).catch(() => ({}))) as { card?: Card }).card;

const ATTACHMENT = 'https://github.com/user-attachments/assets/0f5e-before';

const serve = (cwd: string, env: Record<string, string | undefined>) => {
  const child: ChildProcess = spawn(process.execPath, [cli[1] ?? '', 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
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

// main merges PR #77, whose branch's first commit carries the review file.
const mergedPullRequest = (cwd: string) => {
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
  const dir = path.join(cwd, '.tf', 'review', 'ffff');
  git('checkout', '-q', '-b', 'issue-77');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), 'target = "pr"\nlevel = 3\ncomment = "A shortcut."\n');
  git('add', '.');
  git('commit', '-q', '-m', 'Flag the shortcut');
  const first = git('rev-parse', 'HEAD');
  writeFileSync(path.join(dir, 'comment.toml'), `target = "pr"\ncommit = "${first}"\nlevel = 3\ncomment = "A shortcut."\n`);
  git('commit', '-q', '-am', 'Name the commit');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Merge pull request #77 from thekevinscott/issue-77', 'issue-77');
  git('commit', '-q', '--allow-empty', '-m', 'Later work');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
};

/**
 * The server finds the pull request from the merge commit that brought the flag's commit into main, and reads its body
 * from tf's store through the loop (#3276).
 */
test.skip("The review server answers a pr card's pull request body as HTML, its GitHub images inline", async () => {
  const cwd = gitRepo();
  mergedPullRequest(cwd);
  storePullRequest(cwd, 77, {
    title: 'Cards show the PR',
    body: `Shows the **PR body** on a card.\n\n![before](${ATTACHMENT})\n`,
  });
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/pull-request-body', log), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);

  const answer = await fetch(`${url}api/reviews/ffff/pull-request`);
  expect(answer.status).toBe(200);
  const pullRequest = (await answer.json()) as { number: number; url: string; html: string };
  expect(pullRequest.number).toBe(77);
  expect(pullRequest.url).toBe('https://github.com/thekevinscott/twilightfactory/pull/77');
  expect(pullRequest.html).toContain('<strong>PR body</strong>');
  expect(pullRequest.html).toMatch(/<img src="https:\/\/github\.com\/user-attachments\/assets\/0f5e-before"/);
}, 30_000);

/**
 * Images named by a bare file name load from the review's folder on the server, while GitHub attachment URLs stay as
 * they are.
 */
test.skip("A pr card shows its pull request's body, and images named from the review's folder load from there", async () => {
  const card = await loadCard();
  expect(card).toBeTypeOf('function');
  if (card === undefined) {
    return;
  }

  const review = {
    hash: 'ffff',
    target: 'pr',
    commit: '8841ed66aa11',
    file: null,
    line: null,
    level: 3,
    html: '<p>See <img src="shot.png" alt="shot"></p>',
    source: 'issue #1507',
    created: '2026-12-07T11:30:00.000Z',
    images: ['shot.png'],
    reviewed: false,
    reviewedBy: null,
    reviewedOn: null,
    pending: false,
  };
  const shown = card(review, {
    number: 77,
    url: 'https://github.com/thekevinscott/twilightfactory/pull/77',
    html: ['<p>Shows the <strong>PR body</strong>.</p>', `<p><img src="${ATTACHMENT}" alt="before">`, '<img src="after.png" alt="after"></p>'].join(''),
  });

  expect(shown).toContain('<section class="pull-request">');
  expect(shown).toContain('href="https://github.com/thekevinscott/twilightfactory/pull/77"');
  expect(shown).toContain('<strong>PR body</strong>');
  expect(shown).toContain(`src="${ATTACHMENT}"`);
  expect(shown).toContain('src="/api/reviews/ffff/after.png"');
  expect(shown).toContain('src="/api/reviews/ffff/shot.png"');
});
