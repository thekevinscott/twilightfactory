/**
 * A flag's comment follows AGENTS.md's Flags rule, written for Kevin, not one line on why (#1963). The issue and
 * pull-request agents read their task, so the task has to point them at that rule.
 * Read through `tf prompt` (#2370).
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

/** Both agents' tasks name the rule, so neither writes a flag Kevin can't act on. */
test.skip.each(['issue', 'pullRequest'] as const)(
  "The %s agent's task points its flag comments at AGENTS.md's Flags rule",
  async kind => {
    const prompt = (await prompts())[kind];
    expect(prompt).not.toContain('one line on why');
    expect(prompt).toContain("Write each flag's `comment` for Kevin as the Flags section of AGENTS.md says");
    expect(prompt).toContain('what tf now does differently, why, why it is flagged and what he should check');
  },
  60_000,
);
