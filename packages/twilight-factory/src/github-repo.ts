import { execFile } from "node:child_process";
import { promisify } from "node:util";

const readRepo = async (cwd: string): Promise<string> => {
  const { stdout } = await promisify(execFile)("git", ["remote", "get-url", "origin"], { cwd });
  const match = /github\.com[:/](?<name>.+?)(?:\.git)?$/.exec(stdout.trim());
  if (!match?.groups?.name) {
    throw new Error(`origin is not a GitHub repository: ${stdout.trim()}`);
  }
  return match.groups.name;
};

const repos = new Map<string, Promise<string>>();

// One git call per directory. A failure is not kept, so the next call tries again.
export const githubRepo = (cwd: string): Promise<string> => {
  let repo = repos.get(cwd);
  if (!repo) {
    repo = readRepo(cwd);
    repos.set(cwd, repo);
    repo.catch(() => repos.delete(cwd));
  }
  return repo;
};
