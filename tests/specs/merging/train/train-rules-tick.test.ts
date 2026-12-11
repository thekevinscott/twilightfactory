/**
 * Under merge = "train", tf's loop makes main's ruleset require "Train tests" once, and leaves it alone after (#1877).
 * It never requires branches up to date, so a green train lands though main moved since it was built (#2462). Driven
 * through `tf run` against fixture GitHub (#2370).
 */
import { expect, test } from 'vitest';
import { bodyOf, github, pathOf, repos, runLoop, type Sent } from './train-loop.ts';
// main's ruleset before tf, requiring only the old "Main is green" check, with branches up to date.
// main's ruleset before tf, requiring only the old "Main is green" check.
const RULESET = {
  id: 16_159_010,
  name: 'main',
  target: 'branch',
  source_type: 'Repository',
  enforcement: 'active',
  conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
  bypass_actors: [],
  rules: [
    { type: 'deletion' },
    {
      type: 'required_status_checks',
      parameters: { strict_required_status_checks_policy: true, required_status_checks: [{ context: 'Main is green', integration_id: 15_368 }] },
    },
  ],
};

const rulesetWrites = (sent: Sent[]) => sent.filter(request => request.method !== 'GET' && pathOf(request).startsWith('/rulesets'));
// Every tick lists the rulesets first.
const rulesetReads = (sent: Sent[]) => sent.filter(request => request.method === 'GET' && pathOf(request) === '/rulesets').length;

/**
 * Requiring the train's check keeps any pull request from landing beside the train. Once the rule is in place, later
 * ticks must not rewrite the ruleset.
 */
test('Under merge = train, one tick makes main\'s ruleset require "Train tests" without up-to-date branches, and a second tick writes no ruleset', async () => {
  const { checkout } = repos([]);
  const fixture = github([]);
  fixture.write('rulesets.json', [{ id: RULESET.id, name: RULESET.name }]);
  fixture.write(`rulesets/${RULESET.id}.json`, RULESET);
  const loop = await runLoop(checkout, fixture.dir, { refresh: 3000 });
  await expect.poll(() => rulesetWrites(loop.sent()).length, { timeout: 30_000 }).toBe(1);
  const [first] = rulesetWrites(loop.sent());
  const written = bodyOf(first ?? { method: '', url: '', body: '' });
  // GitHub keeps the ruleset tf wrote.
  fixture.write(`rulesets/${RULESET.id}.json`, { ...RULESET, ...written });
  expect(first?.method).toBe('PUT');
  expect(pathOf(first ?? { method: '', url: '', body: '' })).toBe(`/rulesets/${RULESET.id}`);
  const rules = (written.rules ?? []) as {
    type: string;
    parameters?: { strict_required_status_checks_policy?: boolean; required_status_checks?: { context: string }[] };
  }[];
  const required = rules.find(({ type }) => type === 'required_status_checks')?.parameters;
  expect(required?.required_status_checks?.map(({ context }) => context)).toContain('Train tests');
  expect(required?.strict_required_status_checks_policy).toBe(false);

  const settled = rulesetReads(loop.sent());
  await expect.poll(() => rulesetReads(loop.sent()), { timeout: 30_000 }).toBeGreaterThanOrEqual(settled + 2);
  expect(rulesetWrites(loop.sent())).toHaveLength(1);
}, 90_000);
