/**
 * Every `tf` command answers in under 0.1 s, the ones that read or write GitHub included (#3660). Kevin: "Most functions
 * in tf, including those that depend on external endpoints, should resolve in under .1s." tf answers from its local
 * store, so GitHub's latency should not sit on a command's path. Commands run against the specs' fake GitHub.
 */
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, test } from 'vitest';
import { buildBranch, feeder, github, listed, repos, trainRun } from '../specs/merging/train/train-loop.ts';

const BUDGET_MS = 100;

const RUNS = 5;

const OWNER = 'thekevinscott';

// In release-due, the release on offer is at main's head.
const RELEASE_SHA = 'c'.repeat(40);

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] as number;

// A refusal is an answer too: `tf write` exits 1 when another session may write.
const REFUSALS = /^tf: read-only/;

const tf = async (cwd: string, env: NodeJS.ProcessEnv, args: string[]) => {
  const started = performance.now();
  await promisify(execFile)(cli[0], [...cli.slice(1), ...args], { cwd, env, encoding: 'utf8' }).catch((error: { stderr?: string }) => {
    if (!REFUSALS.test(error.stderr ?? '')) {
      throw new Error(`tf ${args.join(' ')} failed: ${error.stderr ?? String(error)}`);
    }
  });
  return Math.round(performance.now() - started);
};

// The median of five runs after a warm-up. `prepare` sets up each run outside the time, for a write that changes
// what the next run finds.
const timed = async (run: () => Promise<number>, prepare: () => Promise<void> | void = () => undefined) => {
  await prepare();
  await run();
  const runs: number[] = [];
  while (runs.length < RUNS) {
    await prepare();
    runs.push(await run());
  }
  return median(runs);
};

const log = (title: string, medians: Record<string, number>) => {
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(`${title} in ms (budget ${BUDGET_MS}): ${JSON.stringify(medians)}`);
};

// release-due, with what claim, close and dispatch send answered: issue #91 has no pull request on its branch.
const fixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-every-command-'));
  cpSync(fileURLToPath(new URL('../fixtures/pr-pane/release-due', import.meta.url)), dir, { recursive: true });
  cpSync(
    path.join(fileURLToPath(new URL('../fixtures/claim/issue/api.github.com', import.meta.url)), 'graphql#IssuePullRequests.json'),
    path.join(dir, 'api.github.com', 'graphql#IssuePullRequests.json'),
  );
  const repo = path.join(dir, 'api.github.com', 'repos', OWNER, 'twilightfactory');
  const write = (file: string, body: unknown) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), body === undefined ? '' : JSON.stringify(body));
  };
  write('pulls.json', []);
  write(`pulls?head=${OWNER}:issue-91.json`, []);
  write('issues/91.json', { number: 91, state: 'closed' });
  write('issues/91/labels.json', [{ name: 'claim' }]);
  write('issues/91/comments.json', []);
  write('actions/workflows/tests.yml/dispatches.204.json', undefined);
  return dir;
};

/** The commands that only read: each asks tf's loop, which already holds what GitHub said. */
describe('tf commands that read', () => {
  /** Every reading command, after the loop's first answer. Soft asserts report every command that misses. */
  test(`each answers within ${BUDGET_MS}ms`, { timeout: 120_000 }, async () => {
    const cwd = gitRepo();
    const env = startLoop(cwd, {
      ...process.env,
      ...proxyEnv(fixture()),
      GH_TOKEN: 'gho_budget',
      XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')),
    });
    await expect
      .poll(
        async () => JSON.parse((await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' })).stdout).release?.due,
        {
          timeout: 30_000,
        },
      )
      .toBe(true);
    const commands = [
      ['--version'],
      ['--help'],
      ['context'],
      ['state', '--json'],
      ['pane', '--json'],
      ['status'],
      ['issue', '91', '--json'],
      ['issue', 'list', '--json'],
      ['settings', '--json'],
      ['agents', '--json'],
      ['active', '--json'],
      ['prompt', 'issue', '91'],
      ['throughput', '--json'],
    ];
    const medians: Record<string, number> = {};
    for (const args of commands) {
      medians[args.join(' ')] = await timed(() => tf(cwd, env, args));
    }
    log('tf reading commands', medians);
    for (const [command, elapsed] of Object.entries(medians)) {
      expect.soft(elapsed, `median ms for tf ${command}, of ${JSON.stringify(medians)}`).toBeLessThan(BUDGET_MS);
    }
  });
});

/** The commands that change something: tf's settings, its loop's queue, or GitHub. */
describe('tf commands that write', () => {
  /** Each write against a loop and the fake GitHub, which answers at once, so the time is tf's own. */
  test(`each answers within ${BUDGET_MS}ms`, { timeout: 180_000 }, async () => {
    const cwd = gitRepo();
    const env = startLoop(cwd, {
      ...process.env,
      ...proxyEnv(fixture()),
      GH_TOKEN: 'gho_budget',
      XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')),
    });
    await expect
      .poll(
        async () => JSON.parse((await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' })).stdout).release?.due,
        {
          timeout: 30_000,
        },
      )
      .toBe(true);
    const commands = [
      ['set', 'theme', 'light'],
      ['run-agent', 'none', '--json'],
      ['write', 'agent', '--session', '1'],
      ['claim', '91'],
      ['close', '91'],
      ['dispatch', 'plain'],
      ['release', RELEASE_SHA],
    ];
    const medians: Record<string, number> = {};
    for (const args of commands) {
      medians[args.join(' ')] = await timed(() => tf(cwd, env, args));
    }

    const created = mkdtempSync(path.join(tmpdir(), 'tf-issue-create-'));
    const createdRepo = path.join(created, 'api.github.com', 'repos', OWNER, 'twilightfactory');
    mkdirSync(createdRepo, { recursive: true });
    writeFileSync(
      path.join(createdRepo, 'issues.json'),
      JSON.stringify({ number: 120, id: 5120, html_url: `https://github.com/${OWNER}/twilightfactory/issues/120` }),
    );
    const createEnv = { ...process.env, ...proxyEnv(created), GH_TOKEN: 'gho_budget', XDG_RUNTIME_DIR: runtimeDir() };
    const createCwd = gitRepo();
    medians['issue create'] = await timed(() => tf(createCwd, createEnv, ['issue', 'create', '--title', 'A new issue', '--body', 'What it is.', '--json']));

    // A fresh origin for each fork, with #15 riding a train in flight.
    let fork: { checkout: string; env: NodeJS.ProcessEnv } | undefined;
    medians['fork 15'] = await timed(
      () => tf(fork?.checkout ?? '', fork?.env ?? {}, ['fork', '15']),
      () => {
        const { author, checkout, heads } = repos([12, 15]);
        const train = buildBranch(author, 'train', [12, 15], heads);
        const forkFixture = github([feeder(12, heads[12] ?? ''), feeder(15, heads[15] ?? ''), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
        forkFixture.runs(train, trainRun(9, train, null, 'in_progress'));
        forkFixture.write('pulls.json', listed({ number: 41, ref: 'fork-15', sha: '' }));
        fork = { checkout, env: { ...process.env, ...proxyEnv(forkFixture.dir), GH_TOKEN: 'gho_budget', XDG_RUNTIME_DIR: runtimeDir() } };
      },
    );
    log('tf writing commands', medians);
    for (const [command, elapsed] of Object.entries(medians)) {
      expect.soft(elapsed, `median ms for tf ${command}, of ${JSON.stringify(medians)}`).toBeLessThan(BUDGET_MS);
    }
  });
});
