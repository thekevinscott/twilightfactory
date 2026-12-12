/**
 * A train tick past its time bound must not touch git or GitHub once its late read answers, or it builds and pushes
 * `train` beside the newer tick, from what it read before (#2384).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { copiedRepos } from '../../../fixture-copy.ts';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) {
    child.kill('SIGKILL');
  }
});

const HOUR_MS = String(60 * 60 * 1000);
const NAME = 'thekevinscott/twilightfactory';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

const commit = (cwd: string, file: string, text = `${file}\n`) => {
  writeFileSync(path.join(cwd, file), text);
  git(cwd, 'add', file);
  git(cwd, 'commit', '-q', '-m', `edit ${file}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

// A local origin whose path names the GitHub repository, so tf reads the fixture's repo from it and pushes to it.
const repos = () => {
  const dir = copiedRepos('train-tick-late:repos', 'tf-train-late-', buildRepos);
  return {
    dir,
    origin: path.join(dir, 'github.com', `${NAME}.git`),
    checkout: path.join(dir, 'checkout'),
    head: git(path.join(dir, 'author'), 'rev-parse', 'refs/heads/issue-12'),
  };
};

const buildRepos = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-train-late-template-'));
  const origin = path.join(dir, 'github.com', `${NAME}.git`);
  const author = path.join(dir, 'author');
  const checkout = path.join(dir, 'checkout');
  mkdirSync(origin, { recursive: true });
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(dir, 'clone', '-q', origin, author);
  commit(author, '.twilightfactory.toml', 'merge = "train"\n');
  git(author, 'push', '-q', 'origin', 'HEAD:main');
  git(author, 'checkout', '-q', '-b', 'issue-12');
  commit(author, 'pr-12.txt');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/pull/12/head');
  git(dir, 'clone', '-q', origin, checkout);
  return dir;
};

// GitHub's answers: one open pull request, and a first ruleset read that answers after eight seconds, past the two ticks the spec waits for.
const fixture = (dir: string, head: string) => {
  const root = path.join(dir, 'fixture');
  const api = path.join(root, 'api.github.com');
  const repo = path.join(api, 'repos', NAME);
  mkdirSync(repo, { recursive: true });
  const json = (file: string, body: unknown) => writeFileSync(file, body === undefined ? '' : JSON.stringify(body));
  json(path.join(repo, 'pulls.json'), [
    {
      number: 12,
      node_id: 'PR_12',
      draft: false,
      head: { ref: 'issue-12', sha: head },
      base: { ref: 'main' },
      html_url: `https://github.com/${NAME}/pull/12`,
      auto_merge: null,
      labels: [],
    },
  ]);
  json(path.join(repo, 'issues.json'), []);
  json(path.join(repo, 'rulesets@1~8000.json'), []);
  json(path.join(repo, 'rulesets@2.json'), []);
  const conflicts = 'Conflicts';
  json(path.join(api, `graphql#${conflicts}.json`), {
    data: { repository: { pullRequests: { nodes: [{ number: 12, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }] } } },
  });
  return root;
};

const branchHead = (cwd: string, branch: string) => {
  try {
    return git(cwd, 'rev-parse', '--verify', '-q', `refs/heads/${branch}`);
  } catch {
    return '';
  }
};

/**
 * The first train tick waits on a ruleset read past its bound, and a newer tick builds `train`. The spec then turns
 * trains off, so no newer tick builds again. When the late read answers, the late tick must push nothing: origin's
 * `train` stays the one the newer tick built.
 */
test.skip("A train tick whose ruleset read answers after its bound pushes nothing, and origin keeps the newer tick's train", async () => {
  const { dir, origin, checkout, head } = repos();
  const requests = await proxyRequests();
  const env = {
    ...process.env,
    ...proxyEnv(fixture(dir, head), requests.log),
    GH_TOKEN: 'gho_train_tick_late',
    // With writes unspaced in specs a tick here takes well under a second (#2748), and one past its bound pushes nothing (#2384).
    TF_TRAIN_TICK_MS: '1500',
    TF_GITHUB_STALL_MS: '1000',
    TF_REFRESH_MS: '200',
    TF_WATCH_MS: HOUR_MS,
    TF_POLL_MS: HOUR_MS,
    XDG_RUNTIME_DIR: mkdtempSync(path.join(tmpdir(), 'tf-runtime-')),
  };
  const child = spawn(cli[0], [...cli.slice(1), 'run', '--ticks'], { cwd: checkout, env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  await expect.poll(() => output, { timeout: 10_000 }).toMatch(/^tf: train: .*did not finish.*$/m);
  await expect.poll(() => branchHead(origin, 'train'), { timeout: 15_000 }).not.toBe('');
  writeFileSync(path.join(checkout, '.twilightfactory.local.toml'), 'merge = "main"\n');
  // A newer tick that read the config before the change may still be pushing; the second tick to end after it did not.
  const ticks = () => output.match(/^tick: train \d+$/gm)?.length ?? 0;
  const before = ticks();
  await expect.poll(ticks, { timeout: 10_000 }).toBeGreaterThanOrEqual(before + 2);
  const newer = branchHead(origin, 'train');
  // Otherwise the late tick could have pushed already and this spec would check nothing.
  expect(output).not.toMatch(/^tf: train: late tick ended$/m);
  // The late tick has settled once its read answered, past anything it would have built and pushed (#2757).
  await expect.poll(() => output, { timeout: 10_000 }).toMatch(/^tf: train: late tick ended$/m);
  expect(branchHead(origin, 'train')).toBe(newer);
}, 30_000);
