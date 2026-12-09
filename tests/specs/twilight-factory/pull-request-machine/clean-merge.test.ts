/** The PR agent's prompt tells it to merge the base in every time (#844). */
import { expect, test } from 'vitest';
import { pullRequestAgentPrompt } from '../../../../packages/twilight-factory/src/pull-request-agent.ts';

const pr = { number: 40, url: 'https://github.com/owner/name/pull/40', head: 'fix-thing', base: 'main' };

/**
 * GitHub can call a PR conflicting while git merges it cleanly. Merging the base in anyway gives GitHub a new head to
 * recompute (#844).
 */
test('The PR agent merges the base in even when git finds no conflict', () => {
  const prompt = pullRequestAgentPrompt(pr, []);
  expect(prompt).not.toContain('If the branch conflicts');
  expect(prompt).toMatch(/Always merge it.*even when.*merges cleanly/s);
});
