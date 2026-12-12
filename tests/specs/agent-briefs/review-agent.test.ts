/**
 * The review agent's config and brief under agents/review, read as files (#1355).
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const AGENT = '../../../agents/review';
const path = (file: string) => new URL(`${AGENT}/${file}`, import.meta.url);
const read = (file: string) => readFileSync(path(file), 'utf8');

/** A scheduled agent that reviews what merged, after the fact, and files its findings as issues (#1355). */
describe.skip('The review agent', () => {
  /** The scheduled machine starts it from agent.json on its cron, and its findings carry the label. */
  test('is scheduled under agents/review with a cron and a label for its findings', () => {
    expect(existsSync(path('agent.json'))).toBe(true);
    const config: { name: string; cron: string; label: string; disabled?: boolean } = JSON.parse(read('agent.json'));
    expect(config.name).toBe('review');
    expect(config.cron.trim().split(/\s+/)).toHaveLength(5);
    expect(config.label).toBe('review');
    expect(config.disabled).toBeUndefined();
  });

  /** Review comes after the merge, so findings become issues and never block. The brief quotes Kevin, including that all GitHub access goes through packages/gh. */
  test('files findings as issues, never blocks a merge, and checks GitHub access goes through packages/gh', () => {
    expect(existsSync(path('system.md'))).toBe(true);
    const brief = read('system.md');
    expect(brief).toContain("we'll want a code review agent integrated into this factory too");
    expect(brief).toContain('.state/issues/');
    expect(brief).toContain('EVERYTHING needs to go through github');
    expect(brief).toContain('packages/gh');
  });
});
