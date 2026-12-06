import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

// #1084: auto-pickup is a setting of its own, listed even before it is set, so the settings popover can toggle it.

const listed = async (cwd: string) =>
  JSON.parse((await promisify(execFile)(cli[0], [...cli.slice(1), 'settings', '--json'], { cwd, encoding: 'utf8' })).stdout);

const checkout = () => mkdtempSync(path.join(tmpdir(), 'tf-auto-pickup-'));

test('Before it is set, auto-pickup is listed as off', async () => {
  expect(await listed(checkout())).toEqual({ 'auto-pickup': false });
});

test('A stored auto-pickup is listed as stored, beside the other settings', async () => {
  const root = checkout();
  mkdirSync(path.join(root, '.twilightfactory'));
  writeFileSync(path.join(root, '.twilightfactory/state.json'), JSON.stringify({ theme: 'light', 'auto-pickup': true }));
  expect(await listed(root)).toEqual({ 'auto-pickup': true, theme: 'light' });
});
