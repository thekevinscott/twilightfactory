/** The `tf` command's basics: version, help, and the Pi screen it opens. If these break, nothing else in tf runs. */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

const tf = async (...args: string[]) => (await promisify(execFile)(cli[0], [...cli.slice(1), ...args], { encoding: 'utf8' })).stdout.trim();

const { version } = JSON.parse(readFileSync(path.join(cli[1], '../../package.json'), 'utf8'));

/** `tf --version` prints the version from tf's own package.json. */
test.skip('It shows version', async () => {
  expect(await tf('--version')).toEqual(version);
});

/** `tf --help` prints the usage text. */
test.skip('It shows help', async () => {
  expect(await tf('--help')).toContain('Usage: tf');
});

/** `tf pi` opens the Pi coding-agent screen with its default model. */
test.skip('It starts in a coding agent interface', async ({ terminal }) => {
  const term = terminal([...cli, 'pi'].join(' '));
  await expectTerminal(term.getByText('claude-opus-5-5')).toBeVisible();
});
