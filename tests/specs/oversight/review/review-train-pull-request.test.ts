/**
 * Under trains, a pr flag's card is about the pull request the flag came from, not the train it landed in. A pull
 * request reaches the train in a "Train: pull request #N" or "Fix train: pull request #N" merge, and the train lands on
 * main in GitHub's "Merge pull request" merge. The card names the first, and its full diff is that pull request's
 * alone (#2585).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { storePullRequest } from './pull-request-store.ts';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);
type Card = (review: Record<string, unknown>, files: unknown[], merge: string | null, pullRequest: Record<string, unknown>) => string;
const loadCard = async () => ((await import(new URL('card.js', site).href).catch(() => ({}))) as { card?: Card }).card;

const serve = (cwd: string, env: NodeJS.ProcessEnv) => {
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

// Pull requests #77, #78 and #79 ride one train, whose pull request #80 lands on main. #77 carries the flag and
// changes two files; the others change one each.
const trainRepo = (cwd: string) => {
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
  const branch = (name: string, files: string[]) => {
    git('checkout', '-q', '-b', name, 'main');
    for (const file of files) {
      writeFileSync(path.join(cwd, file), `${file}\n`);
    }
    git('add', '.');
    git('commit', '-q', '-m', `Work on ${name}`);
    return git('rev-parse', 'HEAD');
  };
  const flagged = branch('issue-77', ['a.ts', 'b.ts']);
  const dir = path.join(cwd, '.tf', 'review', 'ffff');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), `target = "pr"\ncommit = "${flagged}"\nlevel = 0\ncomment = "A machine change."\n`);
  git('add', '.');
  git('commit', '-q', '-m', 'Flag it');
  branch('issue-78', ['c.ts']);
  branch('issue-79', ['d.ts']);
  git('checkout', '-q', '-b', 'train', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Train: pull request #78 from issue-78', 'issue-78');
  git('merge', '-q', '--no-ff', '-m', 'Train: pull request #77 from issue-77', 'issue-77');
  git('merge', '-q', '--no-ff', '-m', 'Fix train: pull request #79', 'issue-79');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Merge pull request #80 from thekevinbot/train', '-m', 'Train', 'train');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
};

/**
 * The server resolves the flag to pull request #77 through the train's merges: the listed card names it, the pull
 * request section is its body from tf's store (#3276), and the full diff holds only its files.
 */
test.skip("A pr flag that landed through a train names its own pull request and diffs only that pull request's files", async () => {
  const cwd = gitRepo();
  trainRepo(cwd);
  storePullRequest(cwd, 77, { title: 'Cards show the PR', body: 'Shows the **PR body** on a card.\n' });
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/pull-request-body', log), GH_TOKEN: 'gho_review_train' });
  const url = await serve(cwd, env);

  const rows = (await (await fetch(`${url}api/reviews`)).json()) as { hash: string; pr: { number: number } | null }[];
  expect(rows.find(row => row.hash === 'ffff')?.pr?.number).toBe(77);

  const pullRequest = (await (await fetch(`${url}api/reviews/ffff/pull-request`)).json()) as { number: number; title: string };
  expect(pullRequest).toMatchObject({ number: 77, title: 'Cards show the PR' });

  const diff = (await (await fetch(`${url}api/reviews/ffff/diff`)).json()) as { files: { path: string }[] };
  expect(diff.files.map(file => file.path).sort()).toEqual(['.tf/review/ffff/comment.toml', 'a.ts', 'b.ts']);
}, 60_000);

/**
 * A train's merge carries no pull request title, so the card's header takes it from the pull request GitHub returned.
 */
test.skip("A pr card's header names its pull request's title from GitHub when the merge carried none", async () => {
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
    level: 0,
    html: '<p>A machine change.</p>',
    source: 'issue #2585',
    created: null,
    images: [],
    reviewed: false,
    reviewedBy: null,
    reviewedOn: null,
    pending: false,
    repo: 'thekevinscott/twilightfactory',
    subject: 'Work on issue-77',
    pr: { number: 77, title: '' },
  };
  const shown = card(review, [], null, { number: 77, url: 'https://github.com/thekevinscott/twilightfactory/pull/77', title: 'Cards show the PR', html: '' });
  const header = shown.slice(shown.indexOf('<header>'), shown.indexOf('</header>'));
  expect(header).toContain('#77 Cards show the PR');
});
