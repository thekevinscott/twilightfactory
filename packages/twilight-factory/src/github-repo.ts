import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const readRepo = async (cwd: string): Promise<string> => {
  const { stdout } = await promisify(execFile)('git', ['remote', 'get-url', 'origin'], { cwd });
  const match = /github\.com[:/](?<name>.+?)(?:\.git)?$/.exec(stdout.trim());
  if (!match?.groups?.name) {
    throw new Error(`origin is not a GitHub repository: ${stdout.trim()}`);
  }
  return match.groups.name;
};

const readToplevel = async (cwd: string): Promise<string> => (await promisify(execFile)('git', ['rev-parse', '--show-toplevel'], { cwd })).stdout.trim();

// One git call per directory. A failure is not kept, so the next call tries again.
const perDirectory = (read: (cwd: string) => Promise<string>) => {
  const known = new Map<string, Promise<string>>();
  return (cwd: string): Promise<string> => {
    let value = known.get(cwd);
    if (!value) {
      value = read(cwd);
      known.set(cwd, value);
      value.catch(() => known.delete(cwd));
    }
    return value;
  };
};

export const githubRepo = perDirectory(readRepo);

// A command's answer must not wait on git, and a directory's checkout never moves (#3679).
export const gitToplevel = perDirectory(readToplevel);
