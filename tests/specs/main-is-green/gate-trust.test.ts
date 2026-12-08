import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

const read = (name: string) => readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), 'utf8');
const gate = parse(read('main-is-green.yml'));

describe('A pull request cannot edit the gate it is judged by', () => {
  // Both until main's copy listens to pull_request_target; a follow-up drops pull_request (#244).
  test('the gate runs from the base branch, and from the pull request until main has that trigger', () => {
    expect(Object.keys(gate.on).sort()).toEqual(['pull_request', 'pull_request_target']);
  });

  test('the gate carries no flag markers; flags are review files', () => {
    expect(read('main-is-green.yml')).not.toMatch(/<FLAG/);
  });

  test('the gate never checks out the pull request head', () => {
    const steps: { uses?: string; with?: { ref?: string } }[] = gate.jobs['main-is-green'].steps;
    const refs = steps.filter(s => s.uses?.startsWith('actions/checkout')).map(s => s.with?.ref ?? '');
    expect(refs.filter(ref => /head|merge/.test(ref))).toEqual([]);
  });

  test.each(['recheck-blocked.yml', 'recheck-run-ci.yml'])('%s finds the gate runs of both events', name => {
    const workflow = read(name);
    expect(workflow).toMatch(/for event in pull_request pull_request_target/);
    expect(workflow).toContain('event=$event');
  });
});
