import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { readSetting, writeSetting } from '../../../../packages/twilight-factory/src/settings.ts';

// #959: per-checkout settings live in a gitignored .twilightfactory/state.json, read through dirsql.

const checkout = () => mkdtempSync(path.join(tmpdir(), 'tf-settings-store-'));

test('Without .twilightfactory/state.json a setting falls back to its default', async () => {
  expect(await readSetting(checkout(), 'theme', 'dark')).toBe('dark');
});

test('A key missing from state.json falls back to its default', async () => {
  const root = checkout();
  mkdirSync(path.join(root, '.twilightfactory'));
  writeFileSync(path.join(root, '.twilightfactory/state.json'), JSON.stringify({ other: 1 }));
  expect(await readSetting(root, 'theme', 'dark')).toBe('dark');
});

test('A key in state.json is read back with its type', async () => {
  const root = checkout();
  mkdirSync(path.join(root, '.twilightfactory'));
  writeFileSync(path.join(root, '.twilightfactory/state.json'), JSON.stringify({ theme: 'light', width: 80, muted: true }));
  expect(await readSetting(root, 'theme', 'dark')).toBe('light');
  expect(await readSetting(root, 'width', 0)).toBe(80);
  expect(await readSetting(root, 'muted', false)).toBe(true);
});

test('A written setting lands in state.json as a key-value pair and keeps the others', async () => {
  const root = checkout();
  await writeSetting(root, 'theme', 'light');
  await writeSetting(root, 'width', 80);
  expect(JSON.parse(readFileSync(path.join(root, '.twilightfactory/state.json'), 'utf8'))).toEqual({ theme: 'light', width: 80 });
  expect(await readSetting(root, 'theme', 'dark')).toBe('light');
});

test('.twilightfactory/ is gitignored', () => {
  const gitignore = readFileSync(new URL('../../../../.gitignore', import.meta.url), 'utf8');
  expect(gitignore.split('\n')).toContain('.twilightfactory/');
});
