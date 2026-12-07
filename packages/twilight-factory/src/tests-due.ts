import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";

// What the tests_due command reads on stdin (#1301).
export interface TestsDueInput {
  inProgress: boolean;
  lastRun: { startedAt: string; endedAt: string | null; conclusion: string | null } | null;
  newCommits: number;
}

const SCRIPT = fileURLToPath(new URL("../scripts/tests-due.mjs", import.meta.url));
const DEFAULT = '"$TF_TESTS_DUE" 60m';
// A hung command must not hold up the system machine's tick. <FLAG:3> 30s picked without Kevin.
const TIMEOUT = 30_000;

// The configured command, or the shipped script at 60m, run at the repo root with the script's path in $TF_TESTS_DUE.
// Anything but a clean exit that prints `true` counts as not due.
export const testsDue = async (cwd: string, input: TestsDueInput): Promise<boolean> => {
  const command = (await loadConfig(cwd).catch(() => undefined))?.tests_due ?? DEFAULT;
  return new Promise(resolve => {
    const child = execFile("sh", ["-c", command], { cwd, timeout: TIMEOUT, env: { ...process.env, TF_TESTS_DUE: SCRIPT } }, (error, stdout) => {
      resolve(!error && stdout.trim() === "true");
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(JSON.stringify(input));
  });
};
