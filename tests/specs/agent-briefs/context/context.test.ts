/** `tf context`, which prints the repo's context doc for harnesses that don't expand `@` imports in AGENTS.md (#145). */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

/** The command prints the doc as it is on disk, so agents read the same text AGENTS.md imports. */
test.skip('tf context prints the context doc', async () => {
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'context'], { encoding: 'utf8' });
  expect(stdout).toContain('# Twilight Factory');
  expect(stdout).toEqual(readFileSync(path.join(cli[1], '../../docs/context.md'), 'utf8'));
});

/**
 * The doc points at each state machine's README as the source of truth instead of copying it, and names the terms agents meet, such
 * as CREATE_PR and `tests.yml`.
 */
test.skip('tf context describes each state machine and links its README', async () => {
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'context'], { encoding: 'utf8' });
  for (const machine of ['system', 'issue', 'pull-request', 'agent']) {
    expect(stdout).toContain(`(../../state-machines/${machine}/README.md)`);
  }
  expect(stdout).not.toContain('## A failing main, end to end');
  for (const term of ['CREATE_PR', '`tests.yml`']) {
    expect(stdout).toContain(term);
  }
});
