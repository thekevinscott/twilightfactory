/**
 * The loop and the robot popover read each `agent.json` under `agents/` through one dirsql table, so they agree on which
 * scheduled agents exist (#1258). Read through `tf agents` and `tf run-agent`, the loop's answers the popover shows (#2370).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

/** The popover lists only agents the loop will run, so a disabled one doesn't look scheduled. */
test.skip('The robot popover hides a disabled agent, as the loop never runs it', async () => {
  const cwd = gitRepo();
  const configs = { on: { cron: '0 3 * * *', label: 'on' }, off: { cron: '0 3 * * *', label: 'off', disabled: true } };
  for (const [name, config] of Object.entries(configs)) {
    mkdirSync(path.join(cwd, 'agents', name), { recursive: true });
    writeFileSync(path.join(cwd, 'agents', name, 'agent.json'), JSON.stringify({ name, ...config }));
  }
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files'), GH_TOKEN: 'gho_scheduled' });
  const tf = (...args: string[]) => JSON.parse(execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, env, encoding: 'utf8' }));
  expect(tf('agents', '--json').map(({ name }: { name: string }) => name)).toEqual(['on']);
  expect(tf('run-agent', 'off', '--json')).toEqual({ queued: false, message: 'off is not a scheduled agent' });
}, 60_000);

/** `tf agents` and the robot popover list an inactive agent as off rather than hide it, so Kevin sees what he can turn on (#2347). */
test.skip('An agent is active unless its agent.json sets active to false, and the list says which', async () => {
  const cwd = gitRepo();
  const configs = { off: { cron: '0 3 * * *', active: false }, on: { cron: '0 4 * * *', active: true }, bare: { cron: '0 5 * * *' } };
  for (const [name, config] of Object.entries(configs)) {
    mkdirSync(path.join(cwd, 'agents', name), { recursive: true });
    writeFileSync(path.join(cwd, 'agents', name, 'agent.json'), JSON.stringify({ name, label: name, ...config }));
  }
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files'), GH_TOKEN: 'gho_scheduled' });
  const tf = (...args: string[]) => JSON.parse(execFileSync(cli[0], [...cli.slice(1), ...args], { cwd, env, encoding: 'utf8' }));
  expect(tf('agents', '--json').map(({ name, active }: { name: string; active: boolean }) => ({ name, active }))).toEqual([
    { name: 'bare', active: true },
    { name: 'off', active: false },
    { name: 'on', active: true },
  ]);
}, 60_000);
