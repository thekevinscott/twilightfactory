import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

test('tf context prints the context doc', async () => {
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'context'], { encoding: 'utf8' });
  expect(stdout).toContain('# Twilight Factory');
  expect(stdout).toEqual(readFileSync(path.join(cli[1], '../../docs/context.md'), 'utf8'));
});

test('tf context describes each state machine and links its README', async () => {
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'context'], { encoding: 'utf8' });
  for (const machine of ['system', 'issue', 'pull-request', 'agent']) {
    expect(stdout).toContain(`(../../state-machines/${machine}/README.md)`);
  }
  expect(stdout).not.toContain('## A failing main, end to end');
  for (const term of ['FILE_ISSUE', 'CREATE_PR', '`run-ci`', '`tests.yml`']) {
    expect(stdout).toContain(term);
  }
});
