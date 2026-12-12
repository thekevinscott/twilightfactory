/**
 * The tests-flaky agent's config and brief (#1682), and the flaky.yml workflow. tf dispatches flaky.yml for it, which runs
 * the suite n times at one commit, and starts the agent on that run (#2643).
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const ROOT = '../../../';
const path = (file: string) => new URL(`${ROOT}${file}`, import.meta.url);
const read = (file: string) => readFileSync(path(file), 'utf8');

/** A scheduled agent that reads n runs of the suite at one commit and reports the specs that flake (#1682). */
describe.skip('The tests-flaky agent', () => {
  /** Kevin: "It should run the test suite `n` times." tf dispatches flaky.yml with n = 10 and reads it back, with no cron (#2643). */
  test('is under agents/tests-flaky with a label, and has tf dispatch flaky.yml with n = 10 instead of a cron', () => {
    expect(existsSync(path('agents/tests-flaky/agent.json'))).toBe(true);
    const config: { name: string; cron?: string; label: string; runs: number; workflow: string; dispatch: { n: number }; disabled?: boolean } = JSON.parse(
      read('agents/tests-flaky/agent.json'),
    );
    expect(config.name).toBe('tests-flaky');
    expect(config.cron).toBeUndefined();
    expect(config.label).toBe('flaky');
    expect(config.workflow).toBe('flaky.yml');
    expect(config.dispatch).toEqual({ n: 10 });
    expect(config.runs).toBe(1);
    expect(config.disabled).toBeUndefined();
  });

  /** tf fetches the flaky.yml run into `.state/runs/`, so the agent never calls `gh` (#1395). */
  test('reads the flaky.yml run tf put in its worktree and files each flake as an issue', () => {
    const brief = read('agents/tests-flaky/system.md');
    expect(brief).toContain('.state/runs/');
    expect(brief).toContain('flaky.yml');
    expect(brief).toContain('.state/issues/');
    expect(brief).not.toMatch(/`gh /);
  });

  /** A retry hides a flake instead of fixing it. Flakes get removed at the root. */
  test('never retries a flake', () => {
    expect(read('agents/tests-flaky/system.md')).toContain('Never propose a retry');
  });

  /** Ten runs at one commit, on Actions, so the box's memory isn't spent on it. Only tf starts it, when CI is quiet (#2643). The workflow must not retry either. */
  test('runs the suite 10 times by default, at one commit, on GitHub Actions, only when dispatched', () => {
    const workflow = read('.github/workflows/flaky.yml');
    expect(workflow).toMatch(/default: 10\b/);
    expect(workflow).toContain('workflow_dispatch:');
    expect(workflow).not.toContain('schedule:');
    expect(workflow).toContain('node .github/scripts/flaky.mjs');
    expect(workflow).not.toMatch(/retry/i);
  });
});
