/**
 * Under merge = "train", tf's loop makes main's ruleset require "Train tests" once, and leaves it alone after (#1877).
 * It never requires branches up to date, so a green train lands though main moved since it was built (#2462).
 */
import { expect, test } from 'vitest';
import { trainTick } from '../../../../packages/twilight-factory/src/train.ts';
import { checkout, fakeGitHub, type Request, repo } from '../implementors/fakes.ts';

const rulesetPath = `/repos/${repo}/rulesets/16159010`;

const fakeRepo = () => {
  let ruleset: Record<string, unknown> = {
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
        parameters: { strict_required_status_checks_policy: false, required_status_checks: [{ context: 'Main is green', integration_id: 15_368 }] },
      },
    ],
  };
  let settings = { allow_merge_commit: false, delete_branch_on_merge: true };
  const answer = (method: string, body: Request['body'], current: Record<string, unknown>) => (method === 'GET' ? current : { ...current, ...body });
  return fakeGitHub(({ method, url, body }: Request) => {
    const { pathname } = new URL(url);
    if (pathname === rulesetPath) {
      ruleset = answer(method, body, ruleset);
      return ruleset;
    }
    if (pathname === `/repos/${repo}`) {
      settings = answer(method, body, settings) as typeof settings;
      return { full_name: repo, ...settings };
    }
    if (pathname === `/repos/${repo}/rulesets`) {
      return [{ id: ruleset.id, name: ruleset.name }];
    }
    if (pathname.endsWith('/graphql')) {
      return { data: { repository: { pullRequests: { nodes: [] } } } };
    }
    return pathname.endsWith('/pulls') ? [] : {};
  });
};

const rulesetWrites = (requests: Request[]) => requests.filter(({ method, url }) => method !== 'GET' && new URL(url).pathname.includes('/rulesets'));

/**
 * Requiring the train's check keeps any pull request from landing beside the train. Once the rule is in place, later
 * ticks must not rewrite the ruleset.
 */
test('Under merge = train, one tick makes main\'s ruleset require "Train tests" without up-to-date branches, and a second tick writes no ruleset', async () => {
  const { cwd } = checkout();
  const github = fakeRepo();
  const tick = () => trainTick({ cwd, github: github.github, repo, config: async () => ({ merge: 'train' }) });

  await tick();
  const first = rulesetWrites(github.requests);
  expect(first).toHaveLength(1);
  expect(first[0]?.method).toBe('PUT');
  expect(new URL(first[0]?.url ?? '').pathname).toBe(rulesetPath);
  const rules = (first[0]?.body?.rules ?? []) as {
    type: string;
    parameters?: { strict_required_status_checks_policy?: boolean; required_status_checks?: { context: string }[] };
  }[];
  const required = rules.find(({ type }) => type === 'required_status_checks')?.parameters;
  expect(required?.required_status_checks?.map(({ context }) => context)).toContain('Train tests');
  expect(required?.strict_required_status_checks_policy).toBe(false);

  github.requests.length = 0;
  await tick();
  expect(rulesetWrites(github.requests)).toEqual([]);
});
