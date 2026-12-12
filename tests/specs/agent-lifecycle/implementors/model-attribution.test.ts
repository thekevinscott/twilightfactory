/**
 * The model behind each commit and issue can be read back from git and GitHub alone (#1359). These specs read the
 * prompts as text (#2370).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../../', import.meta.url));

/** The trailer goes in every commit, so git log alone says which model wrote a change. */
test.skip('The tf-worker brief asks for a Model trailer on every commit', () => {
  const brief = readFileSync(`${root}packages/twilight-factory/mod/worker/tf-worker.md`, 'utf8');
  expect(brief).toContain('`Model: <provider>/<model id>`');
});

/** Issues the orchestrator files carry the model too, so an issue's author can be traced like a commit's. */
test.skip('The orchestrator ends every issue it files with a Model line', () => {
  const prompt = readFileSync(`${root}packages/twilight-factory/mod/hooks/prompts.ts`, 'utf8');
  expect(prompt).toContain('`Model: <provider>/<model id>`');
});
