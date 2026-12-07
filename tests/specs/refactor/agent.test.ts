import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const AGENT = '../../../agents/refactor';
const path = (file: string) => new URL(`${AGENT}/${file}`, import.meta.url);
const read = (file: string) => readFileSync(path(file), 'utf8');

// A scheduled agent that looks for code to cut, measured by cognitive complexity (#281).
describe('The refactor agent', () => {
  test('is scheduled under agents/refactor with a cron and a label for its findings', () => {
    expect(existsSync(path('agent.json'))).toBe(true);
    const config: { name: string; cron: string; label: string; disabled?: boolean } = JSON.parse(read('agent.json'));
    expect(config.name).toBe('refactor');
    expect(config.cron.trim().split(/\s+/)).toHaveLength(5);
    expect(config.label).toBe('refactor');
    expect(config.disabled).toBeUndefined();
  });

  test("measures complexity, not lines, and keeps Kevin's direction in view", () => {
    expect(existsSync(path('system.md'))).toBe(true);
    const brief = read('system.md');
    expect(brief).toContain('.github/scripts/complexity.mjs');
    expect(brief).toContain('cutting non-test code, as much as it can get away with');
    expect(brief).toContain('It should _not_ be measured on reducing LOC or reducing file count.');
    expect(brief).toContain('.state/issues/');
  });
});
