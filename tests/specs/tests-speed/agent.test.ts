import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const AGENT = '../../../agents/tests-speed';
const path = (file: string) => new URL(`${AGENT}/${file}`, import.meta.url);
const read = (file: string) => readFileSync(path(file), 'utf8');

// A scheduled agent that looks for ways to speed up the test suite (#1310).
describe('The tests-speed agent', () => {
  test('is scheduled under agents/tests-speed with a cron and a label for its findings', () => {
    expect(existsSync(path('agent.json'))).toBe(true);
    const config: { name: string; cron: string; label: string; disabled?: boolean } = JSON.parse(read('agent.json'));
    expect(config.name).toBe('tests-speed');
    expect(config.cron.trim().split(/\s+/)).toHaveLength(5);
    expect(config.label).toBe('speed');
    expect(config.disabled).toBeUndefined();
  });

  test("reads main's timings and keeps Kevin's 1s median target in view", () => {
    expect(existsSync(path('system.md'))).toBe(true);
    const brief = read('system.md');
    expect(brief).toContain('.github/scripts/median.mjs');
    expect(brief).toContain('tests/budget/startup.test.ts');
    expect(brief).toContain("Let's aim to get tests' median to under 1s.");
    expect(brief).toContain('.state/issues/');
  });

  // #1395: tf fetches the runs into the worktree; agents never run the gh CLI.
  test('reads the runs tf put in its worktree, not the gh CLI', () => {
    const brief = read('system.md');
    expect(brief).toContain('.state/runs/');
    expect(brief).not.toMatch(/`gh /);
  });
});
