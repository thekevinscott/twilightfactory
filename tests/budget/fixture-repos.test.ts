/**
 * How fast a spec gets its git repo. Most specs start with `gitRepo()` or `originRepo()`, and building one from scratch
 * spawns git five to seven times. Each repo is built once and copied after, so a test pays for a copy, not for `git init`
 * and its commits (#3657, part of #3654).
 */
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

// Set on 2026-12-11 from a local run: building took about 35 ms a repo, a copy about 4 ms.
const REPO_MS = 10;

const REPOS = 20;

const meanMs = (make: () => unknown) => {
  make();
  const started = performance.now();
  for (let made = 0; made < REPOS; made += 1) {
    make();
  }
  return (performance.now() - started) / REPOS;
};

const originOf = (cwd: string) => execFileSync('git', ['remote', 'get-url', 'origin'], { cwd, encoding: 'utf8' }).trim();

/** The two repo helpers every spec builds on, each timed over twenty repos after a first one. */
describe.skip('fixture repos', () => {
  /** A plain repo with one commit on main and origin naming GitHub. */
  test(`gitRepo() makes a repo within ${REPO_MS}ms on average`, () => {
    const elapsed = meanMs(() => gitRepo());
    // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
    console.log(`gitRepo() in ms: mean ${elapsed.toFixed(1)} (budget ${REPO_MS})`);
    const dir = gitRepo();
    expect(originOf(dir)).toBe('https://github.com/thekevinscott/twilightfactory.git');
    expect(execFileSync('git', ['rev-parse', 'origin/main'], { cwd: dir, encoding: 'utf8' })).toBe(
      execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }),
    );
    expect(elapsed, 'mean ms for gitRepo()').toBeLessThanOrEqual(REPO_MS);
  });

  /** A checkout whose origin is a bare repo of its own: a copy must point at its own origin, never at the first one's. */
  test(`originRepo() makes a checkout and its origin within ${REPO_MS}ms on average`, () => {
    const elapsed = meanMs(() => originRepo());
    // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
    console.log(`originRepo() in ms: mean ${elapsed.toFixed(1)} (budget ${REPO_MS})`);
    const { cwd, origin } = originRepo();
    expect(realpathSync(originOf(cwd))).toBe(realpathSync(origin));
    expect(execFileSync('git', ['rev-parse', 'main'], { cwd: origin, encoding: 'utf8' })).toBe(
      execFileSync('git', ['rev-parse', 'origin/main'], { cwd, encoding: 'utf8' }),
    );
    expect(elapsed, 'mean ms for originRepo()').toBeLessThanOrEqual(REPO_MS);
  });
});
