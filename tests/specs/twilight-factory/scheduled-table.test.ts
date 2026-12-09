/**
 * The loop and the robot popover read each `agent.json` under `agents/` through one dirsql table, so they agree on which
 * scheduled agents exist (#1258).
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { database } from '../../../packages/twilight-factory/src/dirsql.ts';
import { listScheduledAgents, scheduledAgents } from '../../../packages/twilight-factory/src/scheduled-agents.ts';

const withAgents = (configs: Record<string, object>) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-scheduled-table-'));
  for (const [name, config] of Object.entries(configs)) {
    mkdirSync(path.join(dir, 'agents', name), { recursive: true });
    writeFileSync(path.join(dir, 'agents', name, 'agent.json'), JSON.stringify({ name, ...config }));
  }
  return dir;
};

/** The table fills in defaults: a missing label is the agent's name, and a missing `disabled` is 0. */
test("dirsql's scheduled table holds each agent's label and whether it is disabled", async () => {
  const dir = withAgents({
    on: { cron: '0 3 * * *', label: 'qa-report' },
    off: { cron: '0 3 * * *', label: 'off', disabled: true },
    bare: { cron: '0 4 * * *' },
  });
  const rows = await database(dir).query('SELECT name, cron, label, disabled FROM scheduled ORDER BY name');
  expect(rows).toEqual([
    { name: 'bare', cron: '0 4 * * *', label: 'bare', disabled: 0 },
    { name: 'off', cron: '0 3 * * *', label: 'off', disabled: 1 },
    { name: 'on', cron: '0 3 * * *', label: 'qa-report', disabled: 0 },
  ]);
});

/** The popover lists only agents the loop will run, so a disabled one doesn't look scheduled. */
test('The robot popover hides a disabled agent, as the loop never runs it', async () => {
  const dir = withAgents({ on: { cron: '0 3 * * *', label: 'on' }, off: { cron: '0 3 * * *', label: 'off', disabled: true } });
  expect((await listScheduledAgents(dir)).map(({ name }) => name)).toEqual(['on']);
  expect((await scheduledAgents(dir)).map(({ name }) => name)).toEqual(['on']);
});

/** Scheduled agents pause while `main` is failing unless their agent.json opts in (#1625). */
test('An agent runs while main is failing only when its agent.json sets runWhileFailing', async () => {
  const dir = withAgents({ set: { cron: '0 3 * * *', runWhileFailing: true }, unset: { cron: '0 3 * * *' } });
  const agents = await scheduledAgents(dir);
  expect(agents.map(({ name, runWhileFailing }) => ({ name, runWhileFailing }))).toEqual([
    { name: 'set', runWhileFailing: true },
    { name: 'unset', runWhileFailing: undefined },
  ]);
});

/** `tf agents` and the robot popover list an inactive agent as off rather than hide it, so Kevin sees what he can turn on (#2347). */
test('An agent is active unless its agent.json sets active to false, and the list says which', async () => {
  const dir = withAgents({ off: { cron: '0 3 * * *', active: false }, on: { cron: '0 4 * * *', active: true }, bare: { cron: '0 5 * * *' } });
  expect((await listScheduledAgents(dir)).map(({ name, active }) => ({ name, active }))).toEqual([
    { name: 'bare', active: true },
    { name: 'off', active: false },
    { name: 'on', active: true },
  ]);
  expect((await scheduledAgents(dir)).map(({ name, active }) => ({ name, active }))).toEqual([
    { name: 'bare', active: undefined },
    { name: 'off', active: false },
    { name: 'on', active: undefined },
  ]);
});
