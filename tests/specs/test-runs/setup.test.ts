/**
 * CI setup must not depend on GitHub's release downloads or on `just`, so a flaky API call can't fail a run before any test starts (#390).
 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const read = (file: string) => readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8');

/** A GitHub API 500 while downloading just failed run 46732019933 before any test ran (#390). */
test.skip('CI setup downloads no tools from GitHub releases on the runner', () => {
  expect(read('.github/actions/setup-tests/action.yml')).not.toMatch(/uses:\s*extractions\//);
});

/** The workflows call the test scripts directly, so the runner needs no `just` binary to install. */
test.skip('The workflows run tests without just on the runner', () => {
  for (const workflow of ['tests.yml', 'pr-tests.yml']) {
    expect(read(`.github/workflows/${workflow}`)).not.toMatch(/run:\s*just\s/);
  }
});
