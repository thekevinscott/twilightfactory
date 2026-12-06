import { signedIn } from "./state.js";

export const claimIssue = async (cwd: string, number: number) => {
  try {
    const { github, repo } = await signedIn(cwd);
    const [owner = "", name = ""] = repo.split("/");
    await github.rest.issues.addLabels({ owner, repo: name, issue_number: number, labels: ["claim"] });
  } catch (error) {
    process.stderr.write(`tf: couldn't claim #${number}: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
};
