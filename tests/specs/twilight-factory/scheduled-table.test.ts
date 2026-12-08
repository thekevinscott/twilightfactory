import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { database } from '../../../packages/twilight-factory/src/dirsql.ts';
import { listScheduledAgents, scheduledAgents } from '../../../packages/twilight-factory/src/scheduled-agents.ts';

// #1258: the loop and the robot popover read agents/*/agent.json through one dirsql table, so they agree.

const withAgents = (configs: Record<string, object>) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-scheduled-table-'));
  for (const [name, config] of Object.entries(configs)) {
    mkdirSync(path.join(dir, 'agents', name), { recursive: true });
    writeFileSync(path.join(dir, 'agents', name, 'agent.json'), JSON.stringify({ name, ...config }));
  }
  return dir;
};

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

test('The robot popover hides a disabled agent, as the loop never runs it', async () => {
  const dir = withAgents({ on: { cron: '0 3 * * *', label: 'on' }, off: { cron: '0 3 * * *', label: 'off', disabled: true } });
  expect((await listScheduledAgents(dir)).map(({ name }) => name)).toEqual(['on']);
  expect((await scheduledAgents(dir)).map(({ name }) => name)).toEqual(['on']);
});

// #1625: an agent runs while main is failing only when its agent.json says so.
test('An agent runs while main is failing only when its agent.json sets runWhileFailing', async () => {
  const dir = withAgents({ set: { cron: '0 3 * * *', runWhileFailing: true }, unset: { cron: '0 3 * * *' } });
  const agents = await scheduledAgents(dir);
  expect(agents.map(({ name, runWhileFailing }) => ({ name, runWhileFailing }))).toEqual([
    { name: 'set', runWhileFailing: true },
    { name: 'unset', runWhileFailing: undefined },
  ]);
});
