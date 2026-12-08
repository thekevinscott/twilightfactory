import type { Octokit } from "@octokit/rest";
import { type Kind, lastBranchRun, type Run, WORKFLOW } from "./runs.js";

// With merge = "train", open pull requests ride a train/<n> branch built from main, tested as one (#1739).
export const trainBranch = (train: number) => `train/${train}`;

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

export const startTrainRun = async (github: Octokit, repo: string, train: number, kind: Kind): Promise<void> => {
  await github.rest.actions.createWorkflowDispatch({ ...split(repo), workflow_id: WORKFLOW, ref: trainBranch(train), inputs: { kind } });
};

export const trainRun = (github: Octokit, repo: string, train: number): Promise<Run | null> => lastBranchRun(github, repo, trainBranch(train));
