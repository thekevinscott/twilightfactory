// tf-worker's PreToolUse hook on Bash: tf pushes and talks to GitHub for its agents, so the agent may do neither.
// It may not rewrite a commit already on origin/<branch> (reset, amend, rebase): tf's push would fail non-fast-forward (#1041).
// Nor reset away a commit not on origin yet: a dead run's commits are kept for its restart to build on (#1551).
// A commit that stages a spec, or adds one earlier in the same command, must say under Red: that the agent watched it fail (#924), unless it concludes a merge (#2929). The answer is trusted; nothing runs.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { commitOptions, gitCall, runsGhOrPush, walk } from './runs-gh.mjs';
import { onSampleRepo } from './sample-repo.mjs';

const { tool_input: input, cwd: hookCwd } = JSON.parse(readFileSync(0, 'utf8'));
const command = String(input?.command ?? '');
const cwd = hookCwd ?? process.cwd();

const spec = /^tests\/specs\/.*\.test\.ts$/;
// The QA agent stages situations on the sample repo itself (agents/qa/system.md, #1248); tf's own repo stays off limits.
const qaWorktree = /[\\/]\.worktrees[\\/]agent-qa(?:[\\/]|$)/;

const deny = message => {
  process.stderr.write(`${message}\n`);
  process.exitCode = 2;
};

const { commands, heredocs } = walk(command);
const gitCalls = commands.map(({ words }) => gitCall(words)).filter(Boolean);
const dirOf = call => call.dirs.reduce((dir, next) => resolve(dir, next), cwd);

const git = (dir, args) => {
  try {
    return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return '';
  }
};

const succeeds = (dir, args) => {
  try {
    execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

const commitOf = (dir, name) => git(dir, ['rev-parse', '--verify', '-q', `${name}^{commit}`]).trim();

// The commits after target are rewritten; "" rewrites them all.
const rewritesPushed = (dir, target) => {
  const branch = git(dir, ['symbolic-ref', '--short', '-q', 'HEAD']).trim();
  const remote = branch && commitOf(dir, `refs/remotes/origin/${branch}`);
  if (!remote) {
    return;
  }
  const shared = git(dir, ['merge-base', 'HEAD', remote]).trim();
  return shared && !(target && succeeds(dir, ['merge-base', '--is-ancestor', shared, target])) ? branch : undefined;
};

const rewriteTarget = (dir, sub, args) => {
  if (sub === 'commit') {
    return args.includes('--amend') ? commitOf(dir, 'HEAD^') : undefined;
  }
  if (sub === 'reset') {
    const revs = args.filter(arg => !arg.startsWith('-'));
    return args.includes('--') || revs.length !== 1 ? undefined : commitOf(dir, revs[0]) || undefined;
  }
  if (args.some(arg => /^--(?:abort|quit|continue|skip|edit-todo|show-current-patch)$/.test(arg))) {
    return;
  }
  if (args.includes('--root')) {
    return '';
  }
  const optionValue = /^(?:--onto|-[xsX]|--exec|--strategy|--strategy-option)$/;
  const upstream = args.find((arg, i) => !(arg.startsWith('-') || optionValue.test(args[i - 1] ?? '')));
  const base = commitOf(dir, upstream ?? '@{upstream}') || commitOf(dir, 'refs/remotes/origin/main');
  return base ? git(dir, ['merge-base', 'HEAD', base]).trim() : undefined;
};

// A reset to target drops the commits after it; those on no origin branch are lost.
const dropsUnpushed = (dir, sub, target) =>
  sub === 'reset' && target !== undefined && git(dir, ['rev-list', '-n1', 'HEAD', `^${target}`, '--not', '--remotes=origin']).trim() !== '';

const rewrites = () => {
  let unpushed = false;
  for (const call of gitCalls) {
    if (!['reset', 'rebase', 'commit'].includes(call.sub)) {
      continue;
    }
    const dir = dirOf(call);
    const target = rewriteTarget(dir, call.sub, call.rest);
    const branch = target === undefined ? undefined : rewritesPushed(dir, target);
    if (branch) {
      return { branch };
    }
    unpushed ||= dropsUnpushed(dir, call.sub, target);
  }
  return { unpushed };
};

const stagedSpec = (dir, all, added) => {
  const staged = git(dir, ['diff', '--cached', '--name-only', '--diff-filter=AM']);
  const tracked = all || added ? git(dir, ['diff', '--name-only', '--diff-filter=M']) : '';
  const untracked = added ? git(dir, ['ls-files', '--others', '--exclude-standard']) : '';
  return `${staged}\n${tracked}\n${untracked}`.split('\n').some(file => spec.test(file));
};

// Every heredoc counts, so a message written to a file earlier in the command is read too.
const commitMessage = (dir, values) => {
  const parts = [...heredocs];
  for (const [option, value = ''] of values) {
    if (option === 'm' || option === '--message') {
      parts.push(value);
    }
    const file = resolve(dir, value);
    if ((option === 'F' || option === '--file') && value !== '-' && existsSync(file)) {
      parts.push(readFileSync(file, 'utf8'));
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
};

const committing = gitCalls.findIndex(({ sub }) => sub === 'commit');
const { branch: pushedBranch, unpushed } = rewrites();

const gitOut = async args => {
  const result = spawnSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return result.status === 0 ? result.stdout : undefined;
};

if (runsGhOrPush(command) && !(qaWorktree.test(cwd) && (await onSampleRepo(command, cwd, gitOut)))) {
  deny(
    'tf-worker: no gh and no git push. Commit your work; tf pushes it. To say something on a pull request, write comment.md next to the state file; on an issue, commit a review file.',
  );
} else if (pushedBranch) {
  deny(
    `tf-worker: that rewrites a commit already pushed to origin/${pushedBranch}, so tf's push would fail. Leave pushed commits as they are and add a new commit.`,
  );
} else if (unpushed) {
  deny(
    'tf-worker: that reset drops a commit not pushed yet, and tf delivers the commits on this branch. Keep them and add a new commit; to undo one, use git revert.',
  );
} else if (committing !== -1) {
  const call = gitCalls[committing];
  const dir = dirOf(call);
  const { all, values } = commitOptions(call.rest);
  const added = gitCalls.slice(0, committing).some(({ sub }) => sub === 'add');
  const message = commitMessage(dir, values);
  // A merge's staged specs come from the merged branch, not from this agent (#2929).
  const merging = commitOf(dir, 'MERGE_HEAD') !== '';
  if (message !== undefined && !merging && !/^\s*Red:/m.test(message) && stagedSpec(dir, all, added)) {
    deny(
      "You're committing a spec. Did you watch it fail on its assertion? Add a `Red:` section to the message quoting the failure. If it has no behaviour to go red, say why under `Red:`.",
    );
  }
}
