/**
 * The system tab stays live from a stream the loop pushes, with no polling (#2536). A change on GitHub shows in the
 * open page with no reload, and the page picks the stream up again on its own after tf's loop restarts.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';
import { RECORDS_OPERATION, recordsFromDetails } from '../../../pull-request-records.ts';

const WAIT_MS = 20_000;
// Longer than the old 3 s poll, twice over, so a page that still polls asks again inside it. Run on the page's own
// clock, so it fires every timer the page set in that span without the spec waiting it out.
const QUIET_MS = 7000;
const REPO = 'thekevinscott/twilightfactory';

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

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const head = (cwd: string, number: number) => {
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  writeFileSync(path.join(cwd, `pr-${number}.txt`), `${number}\n`);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', `pull request #${number}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

const pull = (number: number, sha: string) => ({
  number,
  node_id: `PR_node${number}`,
  title: `Pull request ${number}`,
  body: null,
  html_url: `https://github.com/${REPO}/pull/${number}`,
  draft: false,
  user: { login: 'thekevinbot' },
  head: { ref: `issue-${number}`, sha },
  base: { ref: 'main' },
  labels: [],
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  closed_at: null,
  merged_at: null,
  auto_merge: null,
});

const write = (dir: string, file: string, body: unknown) => {
  const at = path.join(dir, 'api.github.com', file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, JSON.stringify(body));
};

// Open pull requests waiting for a train, and no train.
const setUp = () => {
  const cwd = gitRepo();
  const heads = Object.fromEntries([13, 14].map(number => [number, head(cwd, number)]));
  git(cwd, 'checkout', '-q', 'main');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const fixture = (open: number[]) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tf-system-live-fixture-'));
    const pulls = open.map(number => pull(number, heads[number] ?? ''));
    write(dir, `repos/${REPO}/pulls.json`, pulls);
    const details = Object.fromEntries(
      open.map(number => [
        `pr${number}`,
        { number, title: `Pull request ${number}`, body: '', mergeable: 'MERGEABLE', closingIssuesReferences: { nodes: [] } },
      ]),
    );
    write(dir, 'graphql#PullRequestDetails.json', { data: { repository: details } });
    // The system tab reads them from tf's store, which this query fills (#3390).
    write(dir, `${RECORDS_OPERATION}.json`, recordsFromDetails(REPO, pulls, details));
    return dir;
  };
  return { cwd, fixture };
};

// Kills every `tf run` in `cwd`, as a loop that stops for a rebuild would.
const stopLoops = (cwd: string) => {
  for (const pid of readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) {
      continue;
    }
    try {
      const argv = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
      if (argv.at(-1) === 'run' && readlinkSync(`/proc/${pid}/cwd`) === cwd) {
        process.kill(Number(pid), 'SIGKILL');
      }
    } catch {
      // Gone already, or not ours to read.
    }
  }
};

// Every time the page asks the loop for the whole view at once, as a poll would.
const reads = (page: Page) => {
  const seen: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/system') {
      seen.push(request.url());
    }
  });
  return seen;
};

const queued = (page: Page) => page.locator('section.apart li.cell .number').allInnerTexts();

/** The open system tab follows the loop's stream (#2536). */
describe.skip('The live system tab', () => {
  /**
   * A pull request opened on GitHub shows in the open tab with no reload, and in all that time the page asks the loop
   * for the view at most once: it listens rather than polls.
   */
  test('A new pull request shows in the open system tab with no reload and no polling', async () => {
    const { cwd, fixture } = setUp();
    const { log } = await proxyRequests();
    const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture([13]), log), GH_TOKEN: 'gho_review' });
    const url = await serve(cwd, env);
    const page = await browser.newPage();
    onTestFinished(() => page.close());
    const asked = reads(page);
    await page.clock.install();
    await page.goto(new URL('/trains/', url).href);
    await page.locator('section.apart li.cell[data-pull="13"]').waitFor({ timeout: WAIT_MS });

    proxyEnv(fixture([13, 14]), log);
    await page.locator('section.apart li.cell[data-pull="14"]').waitFor({ timeout: WAIT_MS });
    await page.clock.runFor(QUIET_MS);

    expect(await queued(page)).toEqual(['#13', '#14']);
    expect(asked.length).toBeLessThanOrEqual(1);
  }, 90_000);

  /**
   * tf's loop stops for longer than the browser's retry, so the review server answers 503 meanwhile, then starts again
   * on a GitHub that changed. The open tab shows the change with no reload.
   */
  test('The system tab picks its stream up again after tf loop restarts, without a reload', async () => {
    const { cwd, fixture } = setUp();
    const { log } = await proxyRequests();
    const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture([13]), log), GH_TOKEN: 'gho_review' });
    const url = await serve(cwd, env);
    const page = await browser.newPage();
    onTestFinished(() => page.close());
    await page.goto(new URL('/trains/', url).href);
    await page.locator('section.apart li.cell[data-pull="13"]').waitFor({ timeout: WAIT_MS });

    // The page tries the stream at least once while the loop is down, and the review server answers 503.
    const down = page.waitForResponse(answer => new URL(answer.url()).pathname === '/api/machines' && answer.status() === 503, {
      timeout: WAIT_MS,
    });
    stopLoops(realpathSync(cwd));
    await down;
    proxyEnv(fixture([13, 14]), log);

    await page.locator('section.apart li.cell[data-pull="14"]').waitFor({ timeout: WAIT_MS });
  }, 90_000);
});
