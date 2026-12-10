/**
 * How fast the review list answers with hundreds of review files, each naming a commit that a merged pull request
 * brought in (#2246). With 653 files the live loop took 10 to 18 seconds to answer `/api/reviews`.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

// Kevin's aim from #2246 was about 2 seconds for both; every pane now loads in under half a second (#2315).
const LIST_MS = 500;
const CARD_MS = 500;

const FLAGS = 600;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const git = (cwd: string, args: string[], input?: string) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8', input }).trim();

// One pull request per flag, each a commit merged into main by GitHub's merge commit, written in one fast-import.
const mergedPullRequests = (cwd: string) => {
  const base = git(cwd, ['rev-parse', 'HEAD']);
  const when = (n: number) => `tf <tf@example.com> ${1_780_000_000 + n} +0000`;
  const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;
  let stream = '';
  let main = base;
  for (let n = 1; n <= FLAGS; n += 1) {
    const change = data(`Change ${n}`);
    const merge = data(`Merge pull request #${n} from tf/issue-${n}\n\nChange ${n}`);
    stream += `commit refs/heads/issue-${n}\nmark :${2 * n}\ncommitter ${when(2 * n)}\n${change}from ${main}\n\n`;
    stream += `commit refs/heads/main\nmark :${2 * n + 1}\ncommitter ${when(2 * n + 1)}\n${merge}from ${main}\nmerge :${2 * n}\n\n`;
    main = `:${2 * n + 1}`;
  }
  const marksFile = path.join(cwd, '.git', 'marks');
  git(cwd, ['fast-import', '--quiet', '--force', `--export-marks=${marksFile}`], stream);
  git(cwd, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  const marks = new Map(
    readFileSync(marksFile, 'utf8')
      .trim()
      .split('\n')
      .map(line => line.split(' ') as [string, string]),
  );
  return Array.from({ length: FLAGS }, (_, index) => marks.get(`:${2 * (index + 1)}`) ?? '');
};

const flags = (cwd: string, commits: string[]) => {
  for (const [index, commit] of commits.entries()) {
    const dir = path.join(cwd, '.tf', 'review', index.toString(16).padStart(8, '0'));
    mkdirSync(dir, { recursive: true });
    const target = index % 2 === 0 ? 'pr' : 'commit';
    writeFileSync(
      path.join(dir, 'comment.toml'),
      `target = "${target}"\ncommit = "${commit.slice(0, 8)}"\nlevel = ${index % 5}\ncomment = "Flag ${index}."\nsource = "issue #${index + 1}"\ncreated = 2026-12-09T11:30:00Z\n`,
    );
  }
};

const serve = (cwd: string, env: Record<string, string | undefined>) => {
  const child: ChildProcess = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  return new Promise<string>((resolve, reject) => {
    let out = '';
    let err = '';
    child.stderr?.on('data', chunk => {
      err += String(chunk);
    });
    child.stdout?.on('data', chunk => {
      out += String(chunk);
      if (out.includes('\n')) {
        resolve(out.split('\n')[0] ?? '');
      }
    });
    child.on('exit', code => reject(new Error(`review-server exited ${code} before printing a URL: ${err}`)));
  });
};

const site = async () => {
  const cwd = gitRepo();
  flags(cwd, mergedPullRequests(cwd));
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review' });
  return serve(cwd, env);
};

const timed = async (run: () => Promise<unknown>) => {
  const started = performance.now();
  await run();
  return Math.round(performance.now() - started);
};

/**
 * The list names each flag's commit and, for a pull-request flag, the pull request that merged it. Reading those from
 * git one flag at a time took seconds per hundred flags and slowed the tf pane while it ran (#2246).
 */
test(`/api/reviews answers ${FLAGS} review files on merged pull requests within ${LIST_MS}ms`, { timeout: 120_000 }, async () => {
  const url = await site();
  let rows: { pr: { number: number } | null }[] = [];
  const elapsed = await timed(async () => {
    rows = await (await fetch(`${url}api/reviews`)).json();
  });
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(`/api/reviews with ${FLAGS} files in ms: ${elapsed} (budget ${LIST_MS})`);
  expect(rows).toHaveLength(FLAGS);
  expect(rows.filter(row => row.pr !== null)).toHaveLength(FLAGS / 2);
  expect(elapsed, 'ms for /api/reviews').toBeLessThanOrEqual(LIST_MS);
});

// The site shows one card at a time.
/** The review tab draws its first card from that list, so a slow list is a blank page (#2246). */
test(`The review tab draws its first card of ${FLAGS} review files within ${CARD_MS}ms`, { timeout: 120_000 }, async () => {
  const url = await site();
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  const elapsed = await timed(async () => {
    await page.goto(url);
    await page.locator('article.card').waitFor({ timeout: 60_000 });
  });
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(`first review card with ${FLAGS} files in ms: ${elapsed} (budget ${CARD_MS})`);
  expect(elapsed, 'ms to the first review card').toBeLessThanOrEqual(CARD_MS);
});
