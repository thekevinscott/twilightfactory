import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';

// What the tests_due command reads on stdin (#1301).
export interface TestsDueInput {
  inProgress: boolean;
  lastRun: { startedAt: string; endedAt: string | null; conclusion: string | null } | null;
  newCommits: number;
}

const SCRIPT = fileURLToPath(new URL('../scripts/tests-due.mjs', import.meta.url));
const DEFAULT = '"$TF_TESTS_DUE" 60m';
// A hung command must not hold up the system machine's tick.
const timeoutMs = () => Number(process.env.TF_TESTS_DUE_TIMEOUT_MS) || 30_000;

// What a tests_due command that failed or printed neither true nor false said, for tf's API (#1302).
export interface TestsDueFailure {
  exitCode: number | null;
  output: string;
}

// The configured command, or the shipped script at 60m, run at the repo root with the script's path in $TF_TESTS_DUE.
// Anything but a clean exit that prints `true` counts as not due.
export const testsDue = async (cwd: string, input: TestsDueInput): Promise<{ due: boolean; failure?: TestsDueFailure }> => {
  const command = (await loadConfig(cwd).catch(() => undefined))?.tests_due ?? DEFAULT;
  return new Promise(resolve => {
    const child = execFile('sh', ['-c', command], { cwd, timeout: timeoutMs(), env: { ...process.env, TF_TESTS_DUE: SCRIPT } }, (error, stdout, stderr) => {
      const answer = stdout.trim();
      if (!error && (answer === 'true' || answer === 'false')) {
        resolve({ due: answer === 'true' });
        return;
      }
      // A command killed by the timeout or a signal has no exit code.
      const code = error ? error.code : 0;
      const exitCode = typeof code === 'number' ? code : null;
      resolve({
        due: false,
        failure: {
          exitCode,
          output: [stdout, stderr]
            .map(text => text.trim())
            .filter(Boolean)
            .join('\n'),
        },
      });
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(JSON.stringify(input));
  });
};
