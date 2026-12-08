import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { latestFire, nextFire, type ScheduledInput, scheduledMachine, scheduledState } from '../src/index.js';

const now = Date.parse('2026-12-06T12:30:00Z');
const hourly = '0 * * * *';

const base: ScheduledInput = {
  cron: hourly,
  running: false,
  due: '2026-12-06T12:00:00.000Z',
  now,
  failing: false,
  runWhileFailing: false,
};

test.each<[string, Partial<ScheduledInput>, string]>([
  ['an agent that never ran starts a run', { due: undefined }, 'NEW_RUN'],
  ['a run that is going stays with the agent machine', { running: true }, 'AGENT'],
  ['a run that is going stays with the agent machine even when the cron fired again', { running: true, due: '2026-12-06T10:00:00.000Z' }, 'AGENT'],
  ['a finished run waits for the next fire', {}, 'WAIT'],
  ['a finished run whose cron fired since starts the next run', { due: '2026-12-06T11:00:00.000Z' }, 'NEW_RUN'],
  ['fires missed while a run went on start one run, not one per fire', { due: '2026-12-06T08:00:00.000Z' }, 'NEW_RUN'],
  ['a fire exactly now is due', { now: Date.parse('2026-12-06T13:00:00Z') }, 'NEW_RUN'],
  ['a daily cron waits until the next day', { cron: '0 9 * * *', due: '2026-12-06T09:00:00.000Z' }, 'WAIT'],
  ['a fire while main is failing waits until main is green', { due: '2026-12-06T11:00:00.000Z', failing: true }, 'WAIT'],
  ['an agent that never ran waits while main is failing', { due: undefined, failing: true }, 'WAIT'],
  ['an agent set to run while main is failing starts its run', { due: '2026-12-06T11:00:00.000Z', failing: true, runWhileFailing: true }, 'NEW_RUN'],
  ['a run that is going stays with the agent machine while main is failing', { running: true, failing: true }, 'AGENT'],
])('It follows the design: %s', (_, input, state) => {
  expect(scheduledState({ ...base, ...input })).toBe(state);
});

test('It gives the fire a new run answers', () => {
  expect(latestFire(hourly, now)).toBe('2026-12-06T12:00:00.000Z');
});

test("It reads the cron in UTC whatever the host's time zone", () => {
  const tz = process.env.TZ;
  process.env.TZ = 'Asia/Kolkata';
  try {
    const at = Date.parse('2026-12-06T12:30:00Z');
    expect(latestFire('0 9 * * *', at)).toBe('2026-12-06T09:00:00.000Z');
    expect(nextFire('0 9 * * *', at)).toBe('2026-12-07T09:00:00.000Z');
  } finally {
    if (tz === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = tz;
    }
  }
});

test("It reads an agent's cron from its agent.json", () => {
  const config = JSON.parse(readFileSync(new URL('../../../../tests/fixtures/scheduled-agent/agent.json', import.meta.url), 'utf8')) as { cron: string };
  expect(scheduledState({ ...base, cron: config.cron, due: undefined })).toBe('NEW_RUN');
  expect(readFileSync(new URL('../../../../tests/fixtures/scheduled-agent/system.md', import.meta.url), 'utf8')).not.toBe('');
});

const once = async function* once<T>(value: T) {
  yield value;
};

test('It is a machine over async inputs', async () => {
  const seen: string[] = [];
  const states = scheduledMachine({
    cron: once(hourly),
    running: once(false),
    due: once(base.due),
    now: once(now),
    failing: once(false),
    runWhileFailing: once(false),
  });
  for await (const state of states) {
    seen.push(state);
  }
  expect(seen).toEqual(['WAIT']);
});
