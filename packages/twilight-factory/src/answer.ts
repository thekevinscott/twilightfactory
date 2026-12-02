import * as gh from "twilight-gh";
import { signedIn } from "./state.js";

// Kevin's answer to a draft waiting on his approval (#519), for a screen that isn't tf's own.
export const approve = async (cwd: string, number: number) => {
  const { github, repo } = await signedIn(cwd);
  const [owner = "", name = ""] = repo.split("/");
  const { data } = await github.rest.pulls.get({ owner, repo: name, pull_number: number });
  await gh.approvePullRequest(github, data.node_id);
};

export const reject = async (cwd: string, number: number) => {
  const { github, repo } = await signedIn(cwd);
  await gh.rejectPullRequest(github, repo, number);
};
