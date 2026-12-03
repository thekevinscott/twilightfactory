import { type ChildProcess, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, expect, test } from 'vitest';

const started: ChildProcess[] = [];
afterEach(() => {
  for (const child of started.splice(0)) { child.kill('SIGKILL'); }
});

// Stands in for the cli/gh-webhook extension: it records how tf started it and stays up, as `gh webhook forward` does.
const fakeGh = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-webhook-bin-'));
  const args = path.join(dir, 'args');
  writeFileSync(path.join(dir, 'gh'), `#!/bin/sh\n[ "$1" = webhook ] || exit 1\nprintf '%s\\n' "$@" > ${args}\nexec sleep 600\n`);
  chmodSync(path.join(dir, 'gh'), 0o755);
  const flag = (name: string) => readFileSync(args, 'utf8').split('\n').find(line => line.startsWith(`--${name}=`))?.slice(name.length + 3) ?? '';
  return { dir, started: () => existsSync(args), flag };
};

// What the forwarder posts for each delivery: GitHub's headers and body, signed with the secret tf gave it.
const deliver = (url: string, secret: string, event: string, payload: object) => {
  const body = JSON.stringify(payload);
  return fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': crypto.randomUUID(),
      'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
    },
    body,
  });
};

test('A delivered pull_request closed event reruns the loop\'s machine with no poll in between (#744)', async () => {
  const gh = fakeGh();
  const { log } = await proxyRequests();
  // Polls fast enough to see the change within the test if tf still watched every TF_WATCH_MS.
  const env = { ...process.env, ...proxyEnv('pr-pane/fading', log), GH_TOKEN: 'gho_webhooks', TF_WEBHOOKS: '1', TF_WATCH_MS: '200', TF_POLL_MS: '600000', PATH: `${gh.dir}:${process.env.PATH}` };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  const changes = () => output.match(/^changed: issues$/gm)?.length ?? 0;
  await expect.poll(changes, { timeout: 15_000 }).toBe(1);
  await expect.poll(gh.started, { timeout: 10_000 }).toBe(true);
  expect(gh.flag('repo')).toBe('thekevinscott/twilightfactory');
  expect(gh.flag('events').split(',')).toEqual(expect.arrayContaining(['pull_request', 'issues', 'push', 'workflow_run']));

  proxyEnv('pr-pane/fading-merged', log);
  await sleep(1500);
  expect(changes()).toBe(1);

  const response = await deliver(gh.flag('url'), gh.flag('secret'), 'pull_request', { action: 'closed', number: 1, pull_request: { number: 1, merged: true } });
  expect(response.ok).toBe(true);
  await expect.poll(changes, { timeout: 5000 }).toBe(2);
}, 40_000);

test('A delivery with a bad signature reruns nothing (#744)', async () => {
  const gh = fakeGh();
  const { log } = await proxyRequests();
  const env = { ...process.env, ...proxyEnv('pr-pane/fading', log), GH_TOKEN: 'gho_webhooks_bad', TF_WEBHOOKS: '1', TF_POLL_MS: '600000', PATH: `${gh.dir}:${process.env.PATH}` };
  const child = spawn(cli[0], [...cli.slice(1), 'run'], { cwd: gitRepo(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  const changes = () => output.match(/^changed: issues$/gm)?.length ?? 0;
  await expect.poll(changes, { timeout: 15_000 }).toBe(1);
  await expect.poll(gh.started, { timeout: 10_000 }).toBe(true);

  proxyEnv('pr-pane/fading-merged', log);
  const response = await deliver(gh.flag('url'), 'not-the-secret', 'pull_request', { action: 'closed', number: 1 });
  expect(response.ok).toBe(false);
  await sleep(1500);
  expect(changes()).toBe(1);
}, 40_000);
