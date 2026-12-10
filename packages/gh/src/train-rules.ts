import type { Octokit } from '@octokit/rest';

const BRANCH = 'main';
// The gate trains replaced; a ruleset that still requires it blocks every train PR (#1808).
const RETIRED_CHECK = 'Main is green';
const MAIN_REFS = new Set(['~DEFAULT_BRANCH', '~ALL', `refs/heads/${BRANCH}`]);

interface Rule {
  type: string;
  parameters?: Record<string, unknown>;
}

interface Ruleset {
  id: number;
  name: string;
  target?: string;
  source_type?: string;
  enforcement: string;
  conditions?: { ref_name?: { include?: string[]; exclude?: string[] } };
  bypass_actors?: unknown[];
  rules?: Rule[];
}

interface StatusCheck {
  context: string;
  integration_id?: number;
}

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

const targetsMain = ({ target, source_type: source, conditions }: Ruleset) =>
  target === 'branch' && source === 'Repository' && (conditions?.ref_name?.include ?? []).some(ref => MAIN_REFS.has(ref));

const mainRuleset = async (github: Octokit, repo: string): Promise<Ruleset | undefined> => {
  const { data: summaries } = await github.request('GET /repos/{owner}/{repo}/rulesets', { ...split(repo), includes_parents: false });
  for (const { id } of summaries as Ruleset[]) {
    const { data } = await github.request('GET /repos/{owner}/{repo}/rulesets/{ruleset_id}', { ...split(repo), ruleset_id: id });
    if (targetsMain(data as Ruleset)) {
      return data as Ruleset;
    }
  }
  return undefined;
};

const pullRequestRule = (): Rule => ({
  type: 'pull_request',
  parameters: {
    required_approving_review_count: 0,
    dismiss_stale_reviews_on_push: false,
    require_code_owner_review: false,
    require_last_push_approval: false,
    required_review_thread_resolution: false,
    allowed_merge_methods: ['merge'],
  },
});

const withMergeCommits = (rule: Rule): Rule => {
  const methods = rule.parameters?.allowed_merge_methods as string[] | undefined;
  if (methods === undefined || methods.includes('merge')) {
    return rule;
  }
  return { ...rule, parameters: { ...rule.parameters, allowed_merge_methods: [...methods, 'merge'] } };
};

const withCheck = (rule: Rule, check: string): Rule => {
  const checks = ((rule.parameters?.required_status_checks ?? []) as StatusCheck[]).filter(({ context }) => context !== check && context !== RETIRED_CHECK);
  return {
    ...rule,
    parameters: { ...rule.parameters, strict_required_status_checks_policy: false, required_status_checks: [...checks, { context: check }] },
  };
};

const inPlace = (rules: Rule[], check: string) => {
  const pullRequest = rules.find(({ type }) => type === 'pull_request');
  const checks = rules.find(({ type }) => type === 'required_status_checks')?.parameters;
  const methods = pullRequest?.parameters?.allowed_merge_methods as string[] | undefined;
  return (
    pullRequest !== undefined &&
    (methods === undefined || methods.includes('merge')) &&
    checks !== undefined &&
    checks.strict_required_status_checks_policy !== true &&
    ((checks.required_status_checks ?? []) as StatusCheck[]).some(({ context }) => context === check) &&
    ((checks.required_status_checks ?? []) as StatusCheck[]).every(({ context }) => context !== RETIRED_CHECK)
  );
};

const trainRules = (rules: Rule[], check: string): Rule[] => {
  const all = [
    ...rules,
    ...(rules.some(({ type }) => type === 'pull_request') ? [] : [pullRequestRule()]),
    ...(rules.some(({ type }) => type === 'required_status_checks') ? [] : [{ type: 'required_status_checks', parameters: {} }]),
  ];
  return all.map(rule => {
    if (rule.type === 'pull_request') {
      return withMergeCommits(rule);
    }
    if (rule.type === 'required_status_checks') {
      return withCheck(rule, check);
    }
    return rule;
  });
};

// Trains land by pull request on a main that requires `check`, though not up to date: a green train lands even once
// main has moved (#2462). tf recreates `train`
// after each landing, so GitHub must not delete head branches. Main is guarded by a ruleset, which
// classic protection would only stack beside, so the ruleset is updated in place and its other rules kept (#1820).
// A ruleset already in place is left alone, repository settings included, so tf's loop can call it every tick (#1877).
export const setUpTrainRules = async (github: Octokit, repo: string, check: string): Promise<void> => {
  const ruleset = await mainRuleset(github, repo);
  if (ruleset !== undefined && inPlace(ruleset.rules ?? [], check)) {
    return;
  }
  if (ruleset === undefined) {
    await github.request('POST /repos/{owner}/{repo}/rulesets', {
      ...split(repo),
      name: BRANCH,
      target: 'branch',
      enforcement: 'active',
      conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
      rules: trainRules([], check) as never,
    });
  } else {
    await github.request('PUT /repos/{owner}/{repo}/rulesets/{ruleset_id}', {
      ...split(repo),
      ruleset_id: ruleset.id,
      name: ruleset.name,
      target: ruleset.target,
      enforcement: ruleset.enforcement,
      conditions: ruleset.conditions,
      ...(ruleset.bypass_actors === undefined ? {} : { bypass_actors: ruleset.bypass_actors }),
      rules: trainRules(ruleset.rules ?? [], check),
    } as never);
  }
  await github.request('PATCH /repos/{owner}/{repo}', { ...split(repo), allow_merge_commit: true, delete_branch_on_merge: false });
};
