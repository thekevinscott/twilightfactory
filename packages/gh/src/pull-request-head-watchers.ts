import type { Found, PollContext } from "./events.js";
import { defineWatcher } from "./events.js";
import { PER_PAGE } from "./pull-request-watchers.js";
import { type ApiRun, RUN_CI_LABEL, type Run, toRun, WORKFLOW } from "./runs.js";
import { actionOf } from "./workflow-run-watcher.js";

export interface PullRequestHead {
  number: number;
  headSha: string;
  committedAt: string | undefined;
  base: string;
  baseSha: string;
  baseCommittedAt: string | undefined;
}

export interface PullRequestRun {
  number: number;
  run: Run;
}

export interface PullRequestCheck {
  number: number;
  headSha: string;
  check: { id: number; name: string; conclusion: string | null; completedAt: string };
}

interface OpenItem {
  number: number;
  head: { sha: string };
  base: { ref: string; sha: string };
  labels: { name: string }[];
}

interface ApiCheck {
  id: number;
  name: string;
  head_sha: string;
  conclusion: string | null;
  completed_at: string | null;
}

// The same URL as openPullsEndpoint, so these reads share one ETag with the hub's poll.
const openPulls = ({ get }: PollContext) => get<OpenItem[]>("GET /repos/{owner}/{repo}/pulls", { state: "open", per_page: PER_PAGE });

const onHead = (open: OpenItem[], sha: string) => open.filter(item => item.head.sha === sha).map(({ number }) => number);

// Each open pull request's head and base, with the commits' dates. A commit never changes, so each sha is read once.
export const pullRequestHeadWatcher = () => {
  const dates = new Map<string, string | undefined>();
  const dateOf = async ({ get }: PollContext, sha: string) => {
    if (!dates.has(sha)) {
      const { commit } = await get<{ commit: { committer: { date?: string } | null } }>("GET /repos/{owner}/{repo}/commits/{ref}", { ref: sha });
      dates.set(sha, commit.committer?.date);
    }
    return dates.get(sha);
  };
  const heads = async (context: PollContext, only?: number): Promise<Found<PullRequestHead>[]> => {
    const open = await openPulls(context);
    const found: Found<PullRequestHead>[] = [];
    for (const { number, head, base } of open) {
      if (only !== undefined && number !== only) { continue; }
      const committedAt = await dateOf(context, head.sha);
      const baseCommittedAt = await dateOf(context, base.sha);
      found.push({
        type: "pull_request_head.pushed",
        key: `${number}:${head.sha}:${base.sha}`,
        data: { number, headSha: head.sha, committedAt, base: base.ref, baseSha: base.sha, baseCommittedAt },
      });
    }
    if (only === undefined) {
      const kept = new Set(open.flatMap(({ head, base }) => [head.sha, base.sha]));
      for (const sha of dates.keys()) {
        if (!kept.has(sha)) { dates.delete(sha); }
      }
    }
    return found;
  };
  return defineWatcher({
    types: ["pull_request_head.pushed"],
    webhook: {
      event: ["push", "pull_request.opened", "pull_request.synchronize", "pull_request.reopened", "pull_request.edited"],
      changes: (webhook, context) => {
        if (webhook.name === "push") {
          const { ref, repository } = webhook.payload;
          return ref === `refs/heads/${repository.default_branch}` ? heads(context) : [];
        }
        return heads(context, webhook.payload.pull_request.number);
      },
    },
    poll: context => heads(context),
  });
};

const runChange = (number: number, run: ApiRun): Found<PullRequestRun> => {
  const action = actionOf(run.status);
  return { type: `pull_request_run.${action}`, key: `${number}:${run.id}:${action}`, data: { number, run: toRun(run) } };
};

// tests.yml runs on open pull requests' heads. It runs on a pull request only by dispatch, which leaves the run's
// pull_requests empty, so a run is matched to pull requests by its head sha.
export const pullRequestRunWatcher = () =>
  defineWatcher({
    types: ["pull_request_run.requested", "pull_request_run.in_progress", "pull_request_run.completed"],
    webhook: {
      event: "workflow_run",
      changes: async ({ payload }, context) => {
        const run = payload.workflow_run as ApiRun & { path: string };
        if (!run.path.endsWith(`/${WORKFLOW}`)) { return []; }
        return onHead(await openPulls(context), run.head_sha).map(number => runChange(number, run));
      },
    },
    poll: async context => {
      const open = await openPulls(context);
      const { workflow_runs: runs } = await context.get<{ workflow_runs: ApiRun[] }>("GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs", {
        workflow_id: WORKFLOW,
        per_page: 100,
      });
      return open.flatMap(({ number, head }) => {
        const newest = runs.find(run => run.head_sha === head.sha);
        return newest ? [runChange(number, newest)] : [];
      });
    },
  });

const checkChange = (number: number, check: ApiCheck): Found<PullRequestCheck> => ({
  type: "pull_request_check.completed",
  key: `${number}:${check.id}:${check.completed_at}`,
  data: { number, headSha: check.head_sha, check: { id: check.id, name: check.name, conclusion: check.conclusion, completedAt: check.completed_at ?? "" } },
});

// Finished check runs on open pull requests' heads. The poll reads one list per pull request, so it reads only those
// labeled run-ci, the ones whose verdict tf acts on; the webhook covers every pull request.
// <FLAG:2> polling only run-ci pull requests is a guess at the cost Kevin accepts.
export const pullRequestCheckWatcher = () =>
  defineWatcher({
    types: ["pull_request_check.completed"],
    webhook: {
      event: "check_run.completed",
      changes: async ({ payload }, context) => {
        const check = payload.check_run as ApiCheck;
        return onHead(await openPulls(context), check.head_sha).map(number => checkChange(number, check));
      },
    },
    poll: async context => {
      const open = await openPulls(context);
      const found: Found<PullRequestCheck>[] = [];
      for (const { number, head, labels } of open) {
        if (labels.every(({ name }) => name !== RUN_CI_LABEL)) { continue; }
        const { check_runs: checks } = await context.get<{ check_runs: ApiCheck[] }>("GET /repos/{owner}/{repo}/commits/{ref}/check-runs", {
          ref: head.sha,
          per_page: 100,
        });
        found.push(...checks.filter(({ completed_at }) => completed_at !== null).map(check => checkChange(number, check)));
      }
      return found;
    },
  });
