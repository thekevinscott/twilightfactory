import type { Octokit } from "@octokit/rest";

const BRANCH = "main";

interface Check {
  context: string;
  app_id?: number;
}

interface Protection {
  required_status_checks?: { checks?: { context: string; app_id?: number | null }[]; contexts?: string[] };
  enforce_admins?: { enabled: boolean };
  required_pull_request_reviews?: Record<string, unknown>;
}

const REVIEW_KEYS = ["dismiss_stale_reviews", "require_code_owner_reviews", "required_approving_review_count", "require_last_push_approval"];

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

const currentProtection = async (github: Octokit, repo: string): Promise<Protection> => {
  try {
    return (await github.request("GET /repos/{owner}/{repo}/branches/{branch}/protection", { ...split(repo), branch: BRANCH })).data as Protection;
  } catch (error) {
    if ((error as { status?: number }).status === 404) { return {}; }
    throw error;
  }
};

const keptChecks = ({ required_status_checks: required }: Protection): Check[] =>
  required?.checks?.map(({ context, app_id }) => (typeof app_id === "number" ? { context, app_id } : { context }))
    ?? required?.contexts?.map(context => ({ context }))
    ?? [];

const keptReviews = ({ required_pull_request_reviews: reviews }: Protection): Record<string, unknown> => {
  if (reviews === undefined) { return { required_approving_review_count: 0 }; }
  return Object.fromEntries(REVIEW_KEYS.filter(key => reviews[key] !== undefined).map(key => [key, reviews[key]]));
};

// Trains land by pull request on a main that requires `check` up to date, and tf recreates `train`
// after each landing, so GitHub must not delete head branches. Main's other rules are kept (#1801).
export const setUpTrainRules = async (github: Octokit, repo: string, check: string): Promise<void> => {
  const protection = await currentProtection(github, repo);
  const checks = keptChecks(protection).filter(({ context }) => context !== check);
  await github.request("PUT /repos/{owner}/{repo}/branches/{branch}/protection", {
    ...split(repo),
    branch: BRANCH,
    // Octokit's types still require the deprecated `contexts`; `checks` replaces it.
    required_status_checks: { strict: true, checks: [...checks, { context: check }] } as { strict: boolean; contexts: string[]; checks: Check[] },
    enforce_admins: protection.enforce_admins?.enabled ?? false,
    required_pull_request_reviews: keptReviews(protection),
    restrictions: null,
  });
  await github.request("PATCH /repos/{owner}/{repo}", { ...split(repo), allow_merge_commit: true, delete_branch_on_merge: false });
};
