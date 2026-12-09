import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const ROOT = '../../../';
const path = (file: string) => new URL(`${ROOT}${file}`, import.meta.url);
const read = (file: string) => readFileSync(path(file), 'utf8');

// #1682: a scheduled agent that reads n runs of the suite at one commit and reports the specs that flake.
describe('The tests-flaky agent', () => {
  test('is scheduled under agents/tests-flaky with a label and the flaky workflow as its runs', () => {
    expect(existsSync(path('agents/tests-flaky/agent.json'))).toBe(true);
    const config: { name: string; cron: string; label: string; runs: number; workflow: string; disabled?: boolean } = JSON.parse(
      read('agents/tests-flaky/agent.json'),
    );
    expect(config.name).toBe('tests-flaky');
    expect(config.cron.trim().split(/\s+/)).toHaveLength(5);
    expect(config.label).toBe('flaky');
    expect(config.workflow).toBe('flaky.yml');
    expect(config.runs).toBeGreaterThan(0);
    expect(config.disabled).toBeUndefined();
  });

  test('reads the flaky runs tf put in its worktree and files each flake as an issue', () => {
    const brief = read('agents/tests-flaky/system.md');
    expect(brief).toContain('.state/runs/');
    expect(brief).toContain('.github/scripts/flaky.mjs');
    expect(brief).toContain('.state/issues/');
    expect(brief).not.toMatch(/`gh /);
  });

  test('never retries a flake', () => {
    expect(read('agents/tests-flaky/system.md')).toContain('Never propose a retry');
  });

  test('runs the suite 10 times by default, at one commit, on GitHub Actions', () => {
    const workflow = read('.github/workflows/flaky.yml');
    expect(workflow).toMatch(/default: 10\b/);
    expect(workflow).toContain('schedule:');
    expect(workflow).toContain('node .github/scripts/flaky.mjs');
    expect(workflow).not.toMatch(/retry/i);
  });
});
