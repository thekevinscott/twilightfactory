/**
 * The tests-flaky agent's config and brief (#1682), and the flaky.yml workflow. Under trains the agent reads the trains'
 * test runs instead, as nothing runs on main (#2087).
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const ROOT = '../../../';
const path = (file: string) => new URL(`${ROOT}${file}`, import.meta.url);
const read = (file: string) => readFileSync(path(file), 'utf8');

/** A scheduled agent that reads n runs of the suite at one commit and reports the specs that flake (#1682). */
describe('The tests-flaky agent', () => {
  /** Its config asks tf for the trains' test runs, and how many (#2087). */
  test("is scheduled under agents/tests-flaky with a label and the trains' test runs as its runs", () => {
    expect(existsSync(path('agents/tests-flaky/agent.json'))).toBe(true);
    const config: { name: string; cron: string; label: string; runs: number; trains: boolean; disabled?: boolean } = JSON.parse(
      read('agents/tests-flaky/agent.json'),
    );
    expect(config.name).toBe('tests-flaky');
    expect(config.cron.trim().split(/\s+/)).toHaveLength(5);
    expect(config.label).toBe('flaky');
    expect(config.trains).toBe(true);
    expect(config.runs).toBeGreaterThan(0);
    expect(config.disabled).toBeUndefined();
  });

  /** tf fetches the runs into `.state/runs/`, so the agent never calls `gh` (#1395). */
  test('reads the train runs tf put in its worktree and files each flake as an issue', () => {
    const brief = read('agents/tests-flaky/system.md');
    expect(brief).toContain('.state/runs/');
    expect(brief).toContain('train-fix-');
    expect(brief).toContain('.state/issues/');
    expect(brief).not.toMatch(/`gh /);
  });

  /** A retry hides a flake instead of fixing it. Flakes get removed at the root. */
  test('never retries a flake', () => {
    expect(read('agents/tests-flaky/system.md')).toContain('Never propose a retry');
  });

  /** Ten runs at one commit, on Actions and on a schedule, so the box's memory isn't spent on it. The workflow must not retry either. */
  test('runs the suite 10 times by default, at one commit, on GitHub Actions', () => {
    const workflow = read('.github/workflows/flaky.yml');
    expect(workflow).toMatch(/default: 10\b/);
    expect(workflow).toContain('schedule:');
    expect(workflow).toContain('node .github/scripts/flaky.mjs');
    expect(workflow).not.toMatch(/retry/i);
  });
});
