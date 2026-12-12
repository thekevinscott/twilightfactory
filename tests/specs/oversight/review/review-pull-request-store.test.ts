/**
 * The review site reads GitHub only from tf's local store: a pr card's pull request comes from the copy under
 * `.twilightfactory/pull-requests/`, never from a read of GitHub when the card opens (#3276, #3273).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { storePullRequest } from './pull-request-store.ts';

const ATTACHMENT = 'https://github.com/user-attachments/assets/0f5e-before';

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
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
};

/**
 * GitHub knows no pull request #77 here; only the store does. The card still gets its title, url and body as markdown
 * rendered to HTML, and the loop sends GitHub nothing about the pull request.
 */
test.skip("A pr card's pull request comes from the store, with no GitHub read", async () => {
  const cwd = gitRepo();
  mergedPullRequest(cwd);
  storePullRequest(cwd, 77, {
    title: 'Cards read the store',
    body: `Reads the **stored body**.\n\n![before](${ATTACHMENT})\n`,
  });
  const { log } = await proxyRequests();
  const empty = mkdtempSync(path.join(tmpdir(), 'tf-review-store-'));
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(empty, log), GH_TOKEN: 'gho_review_store' });
  const url = await serve(cwd, env);

  const answer = await fetch(`${url}api/reviews/ffff/pull-request`);
  expect(answer.status).toBe(200);
  const pullRequest = (await answer.json()) as { number: number; url: string; title: string; html: string };
  expect(pullRequest).toMatchObject({ number: 77, title: 'Cards read the store', url: 'https://github.com/thekevinscott/twilightfactory/pull/77' });
  expect(pullRequest.html).toContain('<strong>stored body</strong>');
  expect(pullRequest.html).toMatch(/<img src="https:\/\/github\.com\/user-attachments\/assets\/0f5e-before"/);

  const sent = requestLog(loopLog(log)) as { method: string; url: string }[];
  expect(sent.filter(({ url: sentUrl }) => /\/pulls\/77(?:[/?]|$)/.test(sentUrl))).toEqual([]);
}, 60_000);
