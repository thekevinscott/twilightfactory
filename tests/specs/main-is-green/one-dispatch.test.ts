import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';
import * as script from '../../../.github/scripts/main-is-green.mjs';

const gate = parse(readFileSync(new URL('../../../.github/workflows/main-is-green.yml', import.meta.url), 'utf8'));

// Two gate runs on one head, such as opened and labeled a second apart, each dispatched tests.yml (#1677).
describe('One tests.yml run per run-ci head', () => {
  test('gate runs on one head wait for each other, whatever their event', () => {
    const concurrency = gate.jobs['main-is-green'].concurrency ?? gate.concurrency;
    expect(concurrency?.group).toContain('github.event.pull_request.head.sha');
    expect(concurrency?.group).not.toContain('event_name');
    expect(concurrency?.['cancel-in-progress'] ?? false).toBe(false);
  });

  test('a gate run that dispatched waits until GitHub lists the run, so the next gate run sees it', async () => {
    const listed = { id: 7, status: 'queued' };
    const answers = [null, null, listed];
    let sleeps = 0;
    const run = await script.waitForListed?.(
      async () => answers.shift() ?? null,
      async () => {
        sleeps += 1;
      },
    );
    expect(run).toEqual(listed);
    expect(sleeps).toBe(2);
  });

  // pull_request_target runs of the gate fail to start (#1621), so the pull_request run must still dispatch.
  test('with the pull_request_target copy failing to start, the pull_request run still dispatches', () => {
    expect(script.decide({ optedIn: true, ownRun: null })).toMatchObject({ pass: false, dispatch: true });
    const step = gate.jobs['main-is-green'].steps.find((s: { run?: string }) => s.run?.includes('main-is-green.mjs'));
    expect(Object.values(step.env ?? {}).join(' ')).not.toContain('event_name');
  });
});
