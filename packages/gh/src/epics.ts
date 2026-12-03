import type { Octokit } from "@octokit/rest";

const split = (repo: string) => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, repo: name };
};

export const closeDoneEpics = async (github: Octokit, repo: string, states: { number: number; state: string }[]): Promise<number[]> => {
  const done = states.filter(({ state }) => state === "DONE").map(({ number }) => number);
  for (const number of done) {
    await github.rest.issues.update({ ...split(repo), issue_number: number, state: "closed", state_reason: "completed" });
  }
  return done;
};
