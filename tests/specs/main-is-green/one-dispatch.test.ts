import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';
import { decide } from '../../../.github/scripts/main-is-green.mjs';

const gate = parse(readFileSync(new URL('../../../.github/workflows/main-is-green.yml', import.meta.url), 'utf8'));

// The gate runs on both pull_request and pull_request_target; only one of them may dispatch (#1669).
describe('One tests.yml run per run-ci head', () => {
  test('the gate tells the script which event it runs on', () => {
    const steps: { env?: Record<string, string> }[] = gate.jobs['main-is-green'].steps;
    expect(steps.some(step => step.env?.EVENT?.includes('github.event_name'))).toBe(true);
  });

  test('with no run on the head, a gate run that does not dispatch still fails and waits', () => {
    const result = decide({ optedIn: true, ownRun: null, dispatches: false });
    expect(result).toMatchObject({ pass: false, dispatch: false });
  });
});
