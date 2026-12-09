/**
 * The QA agent stages situations on the sample repo with gh and git push. Its guard lets those through for the sample repo only;
 * tf's own repo and every other worker stay refused (#1248). The guard decides by where each command acts, the remote a push
 * writes to and the repo gh acts on, not by whether the text mentions the sample repo (#2013).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { workerGuard } from '../../../packages/twilight-factory/mod/hooks/worker-guard.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const guard = `${root}packages/twilight-factory/mod/worker/tf-worker-guard.mjs`;

const worktree = (name: string) => {
  const dir = join(mkdtempSync(join(tmpdir(), 'tf-worker-qa-')), '.worktrees', name);
  mkdirSync(dir, { recursive: true });
  return dir;
};

// A checkout whose origin is the given repo, standing in for the QA agent's scratch clone.
const clone = (repo: string) => {
  const dir = mkdtempSync(join(tmpdir(), 'tf-worker-qa-clone-'));
  execFileSync('git', ['init', '-q', dir]);
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', `https://github.com/${repo}.git`]);
  return dir;
};
const sample = clone('thekevinbot/sample-repo');
const tf = clone('thekevinscott/twilightfactory');
const tfWorktree = join(tf, '.worktrees', 'agent-qa');
mkdirSync(tfWorktree, { recursive: true });

const run = (cwd: string, command: string) =>
  spawnSync('node', [guard], { cwd, input: JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } }), encoding: 'utf8' });

/** The tf-worker agent type's own guard, run as Claude Code runs it, with the hook's cwd. */
describe('tf-worker-guard.mjs', () => {
  /** Each form that targets the sample repo passes: `-R`, `--repo`, a `cd` into a clone of it, or `git -C` on one. */
  test.each([
    'gh pr list -R thekevinbot/sample-repo',
    'gh issue close 3 --repo thekevinbot/sample-repo',
    `cd ${sample} && gh pr create --fill`,
    `git -C ${sample} push origin main`,
  ])('The QA agent may run %s', command => {
    expect(run(worktree('agent-qa'), command).status).toBe(0);
  });

  /** A push from inside a sample-repo clone passes though its text never names the sample repo, as the QA run found (#2013). */
  test('The QA agent may push from a clone of the sample repo', () => {
    expect(run(worktree('agent-qa'), `cd ${sample} && git push -q origin main`).status).toBe(0);
  });

  /** Commands with no repo, or aimed at tf's own repo, are refused, even when a second flag names the sample repo. */
  test.each([
    'gh pr list',
    'git push origin agent-qa',
    'gh issue create -R thekevinscott/twilightfactory --title x',
    'gh pr comment 5 -R thekevinscott/twilightfactory -b x --repo thekevinbot/sample-repo',
  ])('The QA agent may not run %s', command => {
    const { status, stderr } = run(worktree('agent-qa'), command);
    expect(status).toBe(2);
    expect(stderr).toContain('comment.md');
  });

  /**
   * A push to any other remote is refused, whatever else the line says: a later `gh -R` on the sample repo, an `echo`, or a
   * path that holds its name (#2013).
   */
  test.each([
    'git push -q origin qa-draft; gh pr create -R thekevinbot/sample-repo --fill',
    'git push origin main; echo sample-repo',
    'git push origin main # sample-repo',
    `git -C ${tf} push origin main && cat /tmp/sample-repo/notes`,
  ])('The QA agent may not run %s from a clone of another repo', command => {
    expect(run(tfWorktree, command).status).toBe(2);
  });

  /**
   * In a clone of the sample repo, an expansion that bash turns into `-R` on tf's repo is refused: a brace expansion or an
   * unquoted variable. The guard reads the line with a real shell parser, which sees those expansions (#2024).
   */
  test.each([
    `cd ${sample} && gh pr comment 5 {-R,thekevinscott/twilightfactory} -b x`,
    `cd ${sample} && R='-R thekevinscott/twilightfactory'; gh pr comment 5 $R -b x`,
  ])('The QA agent may not run %s', command => {
    expect(run(worktree('agent-qa'), command).status).toBe(2);
  });

  /** The exception belongs to the QA agent's worktree. Issue agents and other scheduled agents are still refused. */
  test.each(['gh pr list -R thekevinbot/sample-repo', `git -C ${sample} push origin main`])('Other workers may not run %s', command => {
    expect(run(worktree('issue-12'), command).status).toBe(2);
    expect(run(worktree('agent-other'), command).status).toBe(2);
  });
});

interface Agent {
  id: string;
  type: string;
  description: string;
  cwd?: string;
}
type Check = ($: unknown, e: { agentId?: string; input: { command: string } }, next: (e: unknown) => unknown) => Promise<{ decision: string } | undefined>;

const check = (agent: Agent, command: string) => {
  let hook: Check | undefined;
  workerGuard(((_event: string, _match: unknown, fn: Check) => {
    hook = fn;
  }) as never);
  const $ = {
    agent: { list: async () => [agent] },
    session: { cwd: async () => agent.cwd ?? tmpdir() },
    process: {
      run: async (argv: readonly string[], init?: { cwd?: string }) => {
        const [file = '', ...args] = argv;
        const ran = spawnSync(file, args, { cwd: init?.cwd, encoding: 'utf8' });
        return { exitCode: ran.status ?? 1, stdout: ran.stdout, stderr: ran.stderr };
      },
    },
  };
  return hook?.($, { agentId: agent.id, input: { command } }, () => ({ decision: 'allow' }));
};

/** The mod's guard, which holds `agent qa` by its name. It reads where the agent runs from the agent's cwd (#2013). */
describe('the mod guard', () => {
  /** In a sample-repo clone, a push that never names the sample repo is allowed, as the QA run expected in step 1 (#2013). */
  test.each([`cd ${sample} && git push -q origin main`, `git -C ${sample} push origin main`, `cd ${sample}; gh pr list`])(
    'The QA agent may run %s',
    async command => {
      const qa = { id: 'q1', type: 'general-purpose', description: 'agent qa', cwd: tfWorktree };
      expect(await check(qa, command)).toEqual({ decision: 'allow' });
    },
  );

  /** From any other checkout, a push is refused even when a later command or an `echo` names the sample repo (#2013). */
  test.each([
    'git push -q origin qa-draft; gh pr create -R thekevinbot/sample-repo --fill',
    'git push origin main; echo sample-repo',
    'gh issue list -R thekevinscott/twilightfactory',
  ])('The QA agent may not run %s from a clone of tf', async command => {
    const qa = { id: 'q1', type: 'general-purpose', description: 'agent qa', cwd: tf };
    expect(await check(qa, command)).toMatchObject({ decision: 'deny', reason: expect.stringContaining('no gh and no git push') });
  });
});
