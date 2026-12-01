import { execFile } from "node:child_process";
import { promisify } from "node:util";

export const githubRepo = async (cwd: string): Promise<string> => {
  const { stdout } = await promisify(execFile)("git", ["remote", "get-url", "origin"], { cwd });
  const match = /github\.com[:/](?<name>.+?)(?:\.git)?$/.exec(stdout.trim());
  if (!match?.groups?.name) {
    throw new Error(`origin is not a GitHub repository: ${stdout.trim()}`);
  }
  return match.groups.name;
};
