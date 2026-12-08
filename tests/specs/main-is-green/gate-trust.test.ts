import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';

const read = (name: string) => readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), 'utf8');
const gate = parse(read('main-is-green.yml'));

describe('The gate it is judged by', () => {
  // pull_request_target never starts on this public repo; Kevin dropped it, reversing #244 step 2 (Refs #1621).
  test('the gate runs on pull_request alone', () => {
    expect(Object.keys(gate.on)).toEqual(['pull_request']);
  });

  test('the gate carries no flag markers; flags are review files', () => {
    expect(read('main-is-green.yml')).not.toMatch(/<FLAG/);
  });

  test('the gate never checks out the pull request head', () => {
    const steps: { uses?: string; with?: { ref?: string } }[] = gate.jobs['main-is-green'].steps;
    const refs = steps.filter(s => s.uses?.startsWith('actions/checkout')).map(s => s.with?.ref ?? '');
    expect(refs.filter(ref => /head|merge/.test(ref))).toEqual([]);
  });

  test.each(['recheck-blocked.yml', 'recheck-run-ci.yml'])('%s finds the gate runs of pull_request alone', name => {
    const workflow = read(name);
    expect(workflow).not.toContain('pull_request_target');
    expect(workflow).toContain('event=pull_request&');
  });
});
