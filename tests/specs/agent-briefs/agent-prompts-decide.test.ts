/**
 * The issue and pull-request agents' task prompts. Nobody answers an agent's question, so it decides, flags the decision in a review
 * file and commits (#1232, #1449, #1454).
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

/**
 * Both prompts tell the agent to decide and flag rather than stop to ask. An issue agent with nothing to change commits a review
 * file, not a comment.md (#1463).
 */
test.skip.each(['issue', 'pullRequest'] as const)(
  "The %s agent's task says nobody will answer, so it decides, flags and commits",
  async kind => {
    const prompt = (await prompts())[kind];
    expect(prompt).toContain('Nobody will answer a question.');
    expect(prompt).toContain('pick the simplest choice that fits, and commit');
    expect(prompt).toContain('`.tf/review/{hash}/comment.toml`');
    expect(prompt).not.toContain('<FLAG:');
    expect(prompt).toContain(kind === 'issue' ? '`source = "issue #12"`' : '`source = "pr #40"`');
    expect(prompt).toContain('`created`');
    // #1463: an issue agent with nothing to change commits a review file instead of a comment.md.
    expect(prompt).toContain(kind === 'issue' ? 'nothing to change, commit only a review file' : 'comment.md` only when there is nothing to change');
    expect(prompt).not.toContain("can't go on without an answer");
    expect(prompt).not.toContain('could not resolve with confidence');
  },
  60_000,
);
