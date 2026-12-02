import * as gh from "twilight-gh";
import { type ConflictReactions, conflictPass } from "./conflicts.js";
import { githubRepo } from "./github-repo.js";
import { type SpecEdit, specEdit } from "./spec-reviewer.js";
import { githubToken, type Verification } from "./token.js";
import { closedBranches, pullMain, type RecentPullRequest, recentPullRequests, sweepWorktrees } from "./worktrees.js";

type GitHub = ReturnType<typeof gh.client>;

const DAY = 24 * 60 * 60 * 1000;
// Marks a merged pull request tf started the spec reviewer on, so no later pass or restart starts another.
const REVIEWED = "<!-- tf:spec-review -->";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// A pass still running when the next poll comes skips that poll.
const single = (pass: () => Promise<void>) => {
  let running: Promise<void> | undefined;
  return () => {
    running ??= pass().finally(() => { running = undefined; });
    return running;
  };
};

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
  // after_pull rebuilt the checkout tf runs from.
  onBuilt: () => void;
}

// Each pass reads the recent pull requests and reacts to what they say now, so a merge made while tf was down counts too.
const closedPullRequests = (cwd: string, github: GitHub, repo: string, { onNotice, onSpecEdit, onMerged, onBuilt }: ClosedReactions) => {
  const started = Date.now();
  // Screen-only: a line is shown when it first appears, not again while later passes repeat it.
  let shown = new Set<string>();
  const banded = new Set<number>();
  return single(async () => {
    const recent = await recentPullRequests(github, repo);
    const merged = recent.filter(pr => pr.merged_at !== null);
    for (const { number, merged_at: at } of merged) {
      if (Date.parse(at ?? "") >= started && !banded.has(number)) { onMerged(number); }
      banded.add(number);
    }
    const pulled = await pullMain(cwd);
    const lines = [...pulled.lines, ...(await sweepWorktrees(cwd, closedBranches(recent)))];
    const lastDay = merged.filter(({ merged_at: at }) => Date.parse(at ?? "") >= Date.now() - DAY);
    for (const pr of lastDay) {
      await reviewSpecs(github, repo, pr, onSpecEdit).catch((error: unknown) => {
        if (gh.isRateLimit(error)) { throw error; }
        lines.push(`did not start the spec reviewer on #${pr.number}: ${message(error)}`);
      });
    }
    const fresh = lines.filter(text => !shown.has(text));
    for (const line of fresh) { onNotice(line); }
    shown = new Set(lines);
    if (pulled.built) { onBuilt(); }
  });
};

// Polls only. Each pass reads GitHub afresh, so a restart changes nothing.
export const pullRequestEvents = async (
  cwd: string,
  onVerification: (verification: Verification) => void,
  onError: (error: unknown) => void,
  conflicts: ConflictReactions,
  closed: ClosedReactions,
  interval: number,
) => {
  const github = gh.client(await githubToken(onVerification));
  const repo = await githubRepo(cwd);
  const passes = [closedPullRequests(cwd, github, repo, closed), single(conflictPass(github, repo, conflicts, onError))];
  let timer: NodeJS.Timeout | undefined;
  return {
    start: () => {
      const tick = () => {
        for (const pass of passes) { void pass().catch(onError); }
      };
      tick();
      timer = setInterval(tick, interval);
    },
    stop: () => clearInterval(timer),
  };
};
