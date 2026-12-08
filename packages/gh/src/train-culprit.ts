import type { Octokit } from "@octokit/rest";
import { type Run, toRun } from "./runs.js";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

// tf's comment on the pull request bisection narrowed a train's failure to (#1733). It names the run, and a commit
// after it lets the pull request back into trains.
const CULPRIT = /<!-- tf:culprit run=(?<run>\d+) -->/;

export const culpritComment = (run: Pick<Run, "id" | "url">) =>
  `<!-- tf:culprit run=${run.id} -->\nTrain run ${run.url} failed, and bisection narrowed it to this pull request. Fix it forward; once you push, it joins the next train.`;

export const markTrainCulprit = async (github: Octokit, repo: string, number: number, run: Pick<Run, "id" | "url">): Promise<void> => {
  await github.rest.issues.createComment({ ...split(repo), issue_number: number, body: culpritComment(run) });
};

// The run the newest culprit comment names, with when it was written.
export const culpritMark = (comments: readonly { body: string; createdAt: string }[]): { runId: number; createdAt: string } | undefined => {
  const marks = comments.flatMap(({ body, createdAt }) => {
    const match = CULPRIT.exec(body);
    return match ? [{ runId: Number(match.groups?.run), createdAt }] : [];
  });
  return marks.toSorted((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)).at(-1);
};

export const workflowRun = async (github: Octokit, repo: string, runId: number): Promise<Run> =>
  toRun((await github.rest.actions.getWorkflowRun({ ...split(repo), run_id: runId })).data);
