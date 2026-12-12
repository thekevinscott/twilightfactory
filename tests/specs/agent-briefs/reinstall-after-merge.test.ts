/**
 * Code merged into an agent's worktree can add a dependency, so the agent installs again after it (#1426). Read through
 * `tf prompt` (#2370).
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const execFileAsync = promisify(execFile);

// tf's loop builds each agent's task, and `tf prompt` prints it, as the mod reads it on every agent start.
const prompts = async () => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('prompts/issue-and-pr'), GH_TOKEN: 'gho_prompts' });
  const ask = async (kind: 'issue' | 'pr', number: number) =>
    (await execFileAsync(cli[0], [...cli.slice(1), 'prompt', kind, String(number)], { cwd, env, encoding: 'utf8' })).stdout;
  return { issue: await ask('issue', 12), pullRequest: await ask('pr', 40) };
};

/** An agent that merges `main` itself must reinstall too, so both prompts say when and where to find the command. */
test.skip.each(['issue', 'pullRequest'] as const)(
  "The %s agent's task says to install again after a merge that changes a lockfile",
  async kind => {
    const prompt = (await prompts())[kind];
    expect(prompt).toMatch(/merge changed a lockfile.*`worktree_setup`.*`\.twilightfactory\.toml`/s);
  },
  60_000,
);
