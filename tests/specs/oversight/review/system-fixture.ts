// The system tab's specs share one fixture: a real git origin with train branches and the GitHub answers about them.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { onTestFinished } from 'vitest';
import { RECORDS_OPERATION, recordsFromRest } from '../../../pull-request-records.ts';

export const WAIT_MS = 20_000;
export const REPO = 'thekevinscott/twilightfactory';

export const serve = (cwd: string, env: Record<string, string | undefined>) => {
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

// A pull request's head: one commit on main adding a file of its own.
const head = (cwd: string, number: number) => {
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  writeFileSync(path.join(cwd, `pr-${number}.txt`), `${number}\n`);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', `pull request #${number}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

// A train branch as tf builds it: main with each head merged in with --no-ff.
const trainBranch = (cwd: string, branch: string, heads: string[]) => {
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  for (const sha of heads) {
    git(cwd, 'merge', '-q', '--no-ff', '-m', `Train: ${sha}`, sha);
  }
  const sha = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'update-ref', `refs/remotes/origin/${branch}`, sha);
  return sha;
};

const pull = (number: number, title: string, ref: string, sha: string) => ({
  number,
  node_id: `PR_node${number}`,
  title,
  body: null,
  html_url: `https://github.com/${REPO}/pull/${number}`,
  draft: false,
  user: { login: 'thekevinbot' },
  head: { ref, sha },
  base: { ref: 'main' },
  labels: [],
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  closed_at: null,
  merged_at: null,
  auto_merge: null,
});

export const run = (sha: string, status: string, conclusion: string | null) => ({
  total_count: 1,
  workflow_runs: [
    {
      id: Number.parseInt(sha.slice(0, 6), 16),
      status,
      conclusion,
      head_sha: sha,
      display_title: 'Tests',
      html_url: `https://github.com/${REPO}/actions/runs/1`,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:10:00Z',
      run_started_at: '2026-12-01T00:00:00Z',
    },
  ],
});

export const write = (dir: string, file: string, body: unknown) => {
  const at = path.join(dir, 'api.github.com', file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, JSON.stringify(body));
};

// Open pull requests: #11 and #12 ride train, #13 came after it was built, #14 conflicts with main, #15 was left out
// of the last build, and #16 rides split-19-a alone, a half of failed train #19, whose tests failed.
export const setUp = () => {
  const cwd = gitRepo();
  const heads = Object.fromEntries([11, 12, 13, 14, 15, 16].map(number => [number, head(cwd, number)]));
  const train = trainBranch(cwd, 'train', [heads[11] ?? '', heads[12] ?? '']);
  const fix = trainBranch(cwd, 'split-19-a', [heads[16] ?? '']);
  git(cwd, 'checkout', '-q', 'main');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const titles: Record<number, string> = {
    11: 'Add the first rider',
    12: 'Add the second rider',
    13: 'Come after the build',
    14: 'Conflict with main',
    15: "Don't merge cleanly",
    16: 'Break the tests',
  };
  const trainBody = ['A train.', `Riders:\n- #11 at ${heads[11]}\n- #12 at ${heads[12]}`, `Left out, as they don't merge cleanly:\n- #15 at ${heads[15]}`].join(
    '\n\n',
  );
  const fixture = (trainRun: ReturnType<typeof run>, more: (dir: string, repo: string) => void = () => undefined) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tf-system-fixture-'));
    const repo = `repos/${REPO}`;
    const pulls = [
      ...Object.entries(titles).map(([number, title]) => pull(Number(number), title, `issue-${number}`, heads[Number(number)] ?? '')),
      pull(20, 'Train', 'train', train),
      pull(21, 'Split of #19, half a', 'split-19-a', fix),
    ];
    write(dir, `${repo}/pulls.json`, pulls);
    // The system tab reads them from tf's store, which this query fills (#3390).
    write(
      dir,
      `${RECORDS_OPERATION}.json`,
      recordsFromRest(REPO, pulls, number => ({ conflicting: number === 14, body: number === 20 ? trainBody : '' })),
    );
    const details = Object.fromEntries(
      [...Object.entries(titles), ['20', 'Train'], ['21', 'Split of #19, half a']].map(([number, title]) => [
        `pr${number}`,
        {
          number: Number(number),
          title,
          body: number === '20' ? trainBody : '',
          mergeable: number === '14' ? 'CONFLICTING' : 'MERGEABLE',
          closingIssuesReferences: { nodes: [] },
        },
      ]),
    );
    write(dir, 'graphql#PullRequestDetails.json', { data: { repository: details } });
    write(dir, `${repo}/actions/workflows/train-tests.yml/runs?head_sha=${train}.json`, trainRun);
    write(dir, `${repo}/actions/workflows/train-tests.yml/runs?head_sha=${fix}.json`, run(fix, 'completed', 'failure'));
    more(dir, repo);
    return dir;
  };
  return { cwd, train, fixture };
};

export const lane = (page: Page, branch: string) => page.locator(`section.lane[data-branch="${branch}"]`);

export const cells = (scope: ReturnType<Page['locator']>) => scope.locator('li.cell .number').allInnerTexts();
