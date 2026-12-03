import * as gh from "twilight-gh";
import { type ConflictReactions, conflictPass } from "./conflicts.js";
import { entity, listen } from "./entity.js";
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

const reviewSpecs = async (github: GitHub, repo: string, pr: RecentPullRequest, onSpecEdit: ((edit: SpecEdit) => Promise<void>) | undefined) => {
  if (!onSpecEdit) { return; }
  const edit = await specEdit(github, repo, pr);
  if (!edit || reviewed(await gh.issueComments(github, repo, pr.number))) { return; }
  await gh.commentOnIssue(github, repo, pr.number, `tf started the spec reviewer on this pull request.\n\n${REVIEWED}`);
  await onSpecEdit(edit);
};

const mergedLastDay = (recent: RecentPullRequest[]) =>
  recent.filter(({ merged_at: at }) => at !== null && Date.parse(at) >= Date.now() - DAY);

// Marks each merged pull request whose spec edits no reviewer has seen, and returns them, for a host that starts
// its reviewers itself. A pull request that fails to read is left for the next call.
export const claimSpecEdits = async (github: GitHub, repo: string) => {
  const edits: SpecEdit[] = [];
  const merged = mergedLastDay(await recentPullRequests(github, repo));
  for (const pr of merged) {
    await reviewSpecs(github, repo, pr, async edit => { edits.push(edit); }).catch((error: unknown) => {
      if (gh.isRateLimit(error)) { throw error; }
    });
  }
  return edits;
};

export interface ClosedReactions {
  onNotice: (text: string) => void;
  // Absent when the host starts no reviewer: a pass would mark pull requests as reviewed.
  onSpecEdit?: (edit: SpecEdit) => Promise<void>;
  // after_pull rebuilt the checkout tf runs from.
  onBuilt: () => void;
}

// Each pass reads the recent pull requests and reacts to what they say now, so a merge made while tf was down counts too.
const closedPullRequests = (cwd: string, github: GitHub, repo: string, { onNotice, onSpecEdit, onBuilt }: ClosedReactions) => {
  // Screen-only: a line is shown when it first appears, not again while later passes repeat it.
  let shown = new Set<string>();
  return entity(async () => {
    const recent = await recentPullRequests(github, repo);
    const pulled = await pullMain(cwd);
    const lines = [...pulled.lines, ...(await sweepWorktrees(cwd, closedBranches(recent)))];
    for (const pr of mergedLastDay(recent)) {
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

export interface Watches {
  hub: gh.Subscriptions;
  // ms between polls of the endpoints the passes read, and of GH's conflict event.
  watch: number;
  poll: number;
}

// Each pass reruns when an input it reads changes, and once at start to catch what changed while tf was down.
// No list read shows a pull request becoming conflicted (GitHub computes it after main moves), so GH's event does.
export const pullRequestEvents = async (
  cwd: string,
  onVerification: (verification: Verification) => void,
  onError: (error: unknown) => void,
  conflicts: ConflictReactions | undefined,
  closed: ClosedReactions,
  { hub, watch, poll }: Watches,
) => {
  const github = gh.client(await githubToken(onVerification));
  const repo = await githubRepo(cwd);
  const run = (pass: () => Promise<void>) => () => void pass().catch(onError);
  const closedPass = run(closedPullRequests(cwd, github, repo, closed));
  const conflictsPass = conflicts ? run(entity(conflictPass(github, repo, conflicts, onError))) : undefined;
  const events = new gh.GH({ github, repo, interval: poll, onError });
  const stops: (() => void)[] = [];
  return {
    start: () => {
      closedPass();
      stops.push(listen(hub, { endpoints: [gh.recentPullsEndpoint, gh.headEndpoint], watch }, closedPass));
      if (conflictsPass) {
        conflictsPass();
        stops.push(listen(hub, { endpoints: [gh.openPullsEndpoint, gh.headEndpoint], watch }, conflictsPass));
        stops.push(events.on("pull_request.conflicted", conflictsPass));
      }
    },
    stop: () => {
      for (const stop of stops.splice(0)) { stop(); }
      void events.stop();
    },
  };
};
