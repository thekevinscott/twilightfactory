/**
 * The tests-speed agent's config and brief under agents/tests-speed, read as files (#1354).
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const AGENT = '../../../agents/tests-speed';
const path = (file: string) => new URL(`${AGENT}/${file}`, import.meta.url);
const read = (file: string) => readFileSync(path(file), 'utf8');

/** A scheduled agent that looks for ways to speed up the test suite (#1310). */
describe.skip('The tests-speed agent', () => {
  /** The scheduled machine starts it from agent.json on its cron, and its findings carry the speed label. */
  test('is scheduled under agents/tests-speed with a cron and a label for its findings', () => {
    expect(existsSync(path('agent.json'))).toBe(true);
    const config: { name: string; cron: string; label: string; disabled?: boolean } = JSON.parse(read('agent.json'));
    expect(config.name).toBe('tests-speed');
    expect(config.cron.trim().split(/\s+/)).toHaveLength(5);
    expect(config.label).toBe('speed');
    expect(config.disabled).toBeUndefined();
  });

  /** The brief points at the median script and the startup budget, and quotes Kevin's 1s median target. */
  test("reads main's timings and keeps Kevin's 1s median target in view", () => {
    expect(existsSync(path('system.md'))).toBe(true);
    const brief = read('system.md');
    expect(brief).toContain('.github/scripts/median.mjs');
    expect(brief).toContain('tests/budget/startup.test.ts');
    expect(brief).toContain("Let's aim to get tests' median to under 1s.");
    expect(brief).toContain('.state/issues/');
  });

  /**
   * Under trains nothing runs on main (#1924), so main's newest runs never change and the agent read the same five
   * stale runs every day (#2539). It asks for the trains' runs instead, as tests-flaky did in #2087.
   */
  test("reads the newest train and fix-train runs, not main's", () => {
    const config: { runs: number; trains?: boolean } = JSON.parse(read('agent.json'));
    expect(config.trains).toBe(true);
    expect(config.runs).toBeGreaterThan(0);
    const brief = read('system.md');
    expect(brief).toContain('train-fix-');
    expect(brief).not.toContain('tests runs on `main`');
  });

  /**
   * Kevin wants an agent that keeps finding ways to make the tests faster, so this one is on again (#2922). Its brief
   * starts from the CI speed report (#2737), rules out sharding (#2359, #2453), knows what is already filed, and asks
   * for per-test timings rather than working around their absence.
   */
  test('is on, and briefed from the CI speed report', () => {
    const config: { active?: boolean } = JSON.parse(read('agent.json'));
    expect(config.active).not.toBe(false);
    const brief = read('system.md');
    expect(brief).toContain('notes/ci-speed.md');
    expect(brief).toContain('#2359');
    expect(brief).toContain('#2453');
    for (const filed of ['#2748', '#2884', '#2919', '#2921']) {
      expect(brief).toContain(filed);
    }
    expect(brief).toMatch(/per-test timings/i);
  });

  /** tf fetches the runs into the worktree; agents never run the gh CLI (#1395). */
  test('reads the runs tf put in its worktree, not the gh CLI', () => {
    const brief = read('system.md');
    expect(brief).toContain('.state/runs/');
    expect(brief).not.toMatch(/`gh /);
  });
});
