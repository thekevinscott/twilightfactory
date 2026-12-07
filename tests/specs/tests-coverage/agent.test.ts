import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const AGENT = '../../../agents/tests-coverage';
const path = (file: string) => new URL(`${AGENT}/${file}`, import.meta.url);
const read = (file: string) => readFileSync(path(file), 'utf8');

// A scheduled agent that looks for behaviour tf ships but no spec checks (#374).
describe('The tests-coverage agent', () => {
  test('is scheduled under agents/tests-coverage with a cron and a label for its findings', () => {
    expect(existsSync(path('agent.json'))).toBe(true);
    const config: { name: string; cron: string; label: string; disabled?: boolean } = JSON.parse(read('agent.json'));
    expect(config.name).toBe('tests-coverage');
    expect(config.cron.trim().split(/\s+/)).toHaveLength(5);
    expect(config.label).toBe('tests-coverage');
    expect(config.disabled).toBeUndefined();
  });

  test('maps what tf ships against the specs and files each gap as its own issue', () => {
    expect(existsSync(path('system.md'))).toBe(true);
    const brief = read('system.md');
    expect(brief).toContain('tests/specs/');
    expect(brief).toContain('packages/state-machines/');
    expect(brief).toContain('.state/issues/');
    expect(brief).toContain('Things that we missed and are not covering');
  });
});
