import * as gh from "twilight-gh";
import { conflictedIssues } from "./conflict-resolver.js";
import { githubRepo } from "./github-repo.js";
import { type SpecEdit, specEdit } from "./spec-reviewer.js";
import { githubToken, type Verification } from "./token.js";
import { closedBranches, pullMain, type RecentPullRequest, recentPullRequests, sweepWorktrees } from "./worktrees.js";

type GitHub = ReturnType<typeof gh.client>;

const DAY = 24 * 60 * 60 * 1000;
// Marks a merged pull request tf started the spec reviewer on, so no later pass or restart starts another.
const REVIEWED = "<!-- tf:spec-review -->";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const reviewed = (comments: string[]) => comments.some(body => body.includes(REVIEWED) || body.startsWith("Spec review:"));

const reviewSpecs = async (github: GitHub, repo: string, pr: RecentPullRequest, onSpecEdit: (edit: SpecEdit) => Promise<void>) => {
  const edit = await specEdit(github, repo, pr);
  if (!edit || reviewed(await gh.issueComments(github, repo, pr.number))) { return; }
  await gh.commentOnIssue(github, repo, pr.number, `tf started the spec reviewer on this pull request.\n\n${REVIEWED}`);
  await onSpecEdit(edit);
};

export interface ClosedReactions {
  onNotice: (text: string) => void;
  onSpecEdit: (edit: SpecEdit) => Promise<void>;
  onMerged: (number: number) => void;
}

// Each pass reads the recent pull requests and reacts to what they say now, so a merge made while tf was down counts too.
const closedPullRequests = (cwd: string, github: GitHub, repo: string, { onNotice, onSpecEdit, onMerged }: ClosedReactions) => {
  const started = Date.now();
  // Screen-only: a line is shown when it first appears, not again while later passes repeat it.
  let shown = new Set<string>();
  const banded = new Set<number>();
  let pass: Promise<void> | undefined;
  const tend = async () => {
    const recent = await recentPullRequests(github, repo);
    const merged = recent.filter(pr => pr.merged_at !== null);
    for (const { number, merged_at: at } of merged) {
      if (Date.parse(at ?? "") >= started && !banded.has(number)) { onMerged(number); }
      banded.add(number);
    }
    const lines = [...(await pullMain(cwd)), ...(await sweepWorktrees(cwd, closedBranches(recent)))];
    const lastDay = merged.filter(({ merged_at: at }) => Date.parse(at ?? "") >= Date.now() - DAY);
    for (const pr of lastDay) {
      await reviewSpecs(github, repo, pr, onSpecEdit).catch((error: unknown) => {
        if (gh.isRateLimit(error)) { throw error; }
        lines.push(`did not start the spec reviewer on #${pr.number}: ${message(error)}`);
      });
    }
    for (const line of lines) {
      if (!shown.has(line)) { onNotice(line); }
    }
    shown = new Set(lines);
  };
  return () => {
    pass ??= tend().finally(() => { pass = undefined; });
    return pass;
  };
};

// Polls only; webhooks need a registered hook or a smee channel.
export const pullRequestEvents = async (
  cwd: string,
  onVerification: (verification: Verification) => void,
  onError: (error: unknown) => void,
  conflicts: { start: (pr: gh.ConflictedPullRequest) => Promise<void>; show: (conflicted: number[], inReview: number[]) => void },
  closed: ClosedReactions,
  interval: number,
) => {
  const github = gh.client(await githubToken(onVerification));
  const repo = await githubRepo(cwd);
  const events = gh.eventSource({
    github,
    repo,
    sources: [gh.pullRequestConflicted({ onConflicting: conflictedIssues(github, repo, conflicts.show, onError) })],
    interval,
    onError: (error, event) =>
      onError(event && !gh.isRateLimit(error) ? new Error(`${event.type} #${(event.data as gh.PullRequest).number}: ${message(error)}`) : error),
  });
  events.on<gh.ConflictedPullRequest>("pull_request.conflicted", ({ data }) => conflicts.start(data));
  const tend = closedPullRequests(cwd, github, repo, closed);
  let timer: NodeJS.Timeout | undefined;
  return {
    start: () => {
      const tick = () => void tend().catch(onError);
      tick();
      timer = setInterval(tick, interval);
      return events.start();
    },
    stop: async () => {
      clearInterval(timer);
      await events.stop();
    },
  };
};
