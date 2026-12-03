import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

// START_AGENT's launch (packages/state-machines/agent/README.md). `seen` is the time of the target's latest change.
export type Launch = (dir: string, stateFile: string, seen: string | undefined) => Promise<void>;

const here = fileURLToPath(import.meta.url);
const wrapperProcess = path.join(path.dirname(here), `agent-wrapper-process${path.extname(here)}`);

// Runs `command(dir)` in the worktree under a detached wrapper process that keeps the state file. Resolves once the
// state file says working, so the next tick can't start the agent twice.
export const agentWrapper = (command: (dir: string) => string[]): Launch => (dir, stateFile, seen) =>
  new Promise((resolve, reject) => {
    const wrapper = spawn(process.execPath, [wrapperProcess, JSON.stringify({ stateFile, seen, command: command(dir) })], {
      cwd: dir,
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    wrapper.once("error", reject);
    wrapper.once("exit", code => reject(new Error(`The agent in ${dir} did not start: its wrapper exited with ${code}`)));
    wrapper.stdout.once("data", () => {
      wrapper.stdout.destroy();
      wrapper.unref();
      resolve();
    });
  });

export const processAlive = (pid: number | undefined) => {
  if (pid === undefined) { return false; }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};
