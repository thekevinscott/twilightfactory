// tf-worker's PreToolUse hook on Bash: tf pushes and talks to GitHub for its agents, so the agent may do neither.
// It may not rewrite a commit already on origin/<branch> (reset, amend, rebase): tf's push would fail non-fast-forward (#1041).
// Nor reset away a commit not on origin yet: a dead run's commits are kept for its restart to build on (#1551).
// A commit that stages a spec, or adds one earlier in the same command, must say under Red: that the agent watched it fail (#924). The answer is trusted; nothing runs.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { onSampleRepo } from './sample-repo.mjs';

const { tool_input: input, cwd: hookCwd } = JSON.parse(readFileSync(0, 'utf8'));
const command = String(input?.command ?? '');
const cwd = hookCwd ?? process.cwd();

// Only where gh runs: a commit message or file content may mention it (#1256).
const gh = /(?:^|[;&|\n]|\$\()\s*(?:\w+=\S*\s+)*gh(?:\s|$)/;
const push = /(?:^|[\s;&|(`])git(?:\s+-[cC]\s+\S+|\s+--?[\w-]+(?:=\S+)?)*\s+push(?:\s|$)/;
const commit = /(?:^|[\s;&|(`])git(?<options>(?:\s+-[cC]\s+\S+|\s+--?[\w-]+(?:=\S+)?)*)\s+commit(?:\s|$)/;
const heredoc = /<<-?\s*(?<quote>["']?)(?<tag>\w+)\k<quote>[^\n]*\n(?<body>[\s\S]*?)\n\s*\k<tag>\s*(?:\n|$)/g;
const messageFlag = /(?:^|\s)(?:-[a-zA-Z]*m|--message)(?:=|\s*)(?<value>"(?:[^"\\]|\\.)*"|'[^']*'|[^\s;&|]+)/g;
const fileFlag = /(?:^|\s)(?:-[a-zA-Z]*F|--file)(?:=|\s*)(?<value>"[^"]*"|'[^']*'|[^\s;&|<]+)/g;
const spec = /^tests\/specs\/.*\.test\.ts$/;
// The QA agent stages situations on the sample repo itself (agents/qa/system.md, #1248); tf's own repo stays off limits.
const qaWorktree = /[\\/]\.worktrees[\\/]agent-qa(?:[\\/]|$)/;

const deny = message => {
  process.stderr.write(`${message}\n`);
  process.exitCode = 2;
};

const unquote = value => value.replace(/^(?<q>["'])(?<inner>[\s\S]*)\k<q>$/, '$<inner>');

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

const rewriteTarget = (dir, sub, rest) => {
  const args = rest.trim().split(/\s+/).filter(Boolean);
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

const rewrite = /(?:^|[\s;&|(`])git(?<options>(?:\s+-[cC]\s+\S+|\s+--?[\w-]+(?:=\S+)?)*)\s+(?<sub>reset|rebase|commit)(?<rest>[^;&|\n)]*)/g;

const rewrites = () => {
  let unpushed = false;
  for (const { groups } of command.matchAll(rewrite)) {
    const at = groups.options.match(/\s-C\s+(?<dir>\S+)/);
    const dir = at ? resolve(cwd, unquote(at.groups.dir)) : cwd;
    const target = rewriteTarget(dir, groups.sub, groups.rest);
    const branch = target === undefined ? undefined : rewritesPushed(dir, target);
    if (branch) {
      return { branch };
    }
    unpushed ||= dropsUnpushed(dir, groups.sub, target);
  }
  return { unpushed };
};

const stagedSpec = (dir, all, added) => {
  const staged = git(dir, ['diff', '--cached', '--name-only', '--diff-filter=AM']);
  const tracked = all || added ? git(dir, ['diff', '--name-only', '--diff-filter=M']) : '';
  const untracked = added ? git(dir, ['ls-files', '--others', '--exclude-standard']) : '';
  return `${staged}\n${tracked}\n${untracked}`.split('\n').some(file => spec.test(file));
};

const commitMessage = dir => {
  const parts = [];
  for (const match of command.matchAll(heredoc)) {
    parts.push(match.groups.body);
  }
  for (const match of command.matchAll(messageFlag)) {
    parts.push(unquote(match.groups.value));
  }
  for (const match of command.matchAll(fileFlag)) {
    const file = resolve(dir, unquote(match.groups.value));
    if (match.groups.value !== '-' && existsSync(file)) {
      parts.push(readFileSync(file, 'utf8'));
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
};

// Heredoc bodies and quoted strings are content; only an unquoted heredoc or a double-quoted string can still run $(...) (#1522).
// An escaped \` or \$ is literal text, such as a quoted push error (#1555).
const substitutions = text => (text.replace(/\\[\s\S]/g, '').match(/\$\([^)]*\)|`[^`]*`/g) ?? []).join(' ');

const runnable = text => {
  const unheredoc = text.replace(heredoc, (match, quote, _tag, body) => {
    const head = match.slice(0, match.indexOf('\n'));
    const expanded = quote ? '' : substitutions(body);
    return `${head} ${expanded}\n`;
  });
  return unheredoc.replace(/\\[\s\S]|'[^']*'?|"(?:[^"\\]|\\[\s\S])*"?/g, token => {
    if (token.startsWith("'")) {
      return "''";
    }
    return token.startsWith('"') ? `"${substitutions(token)}"` : token;
  });
};

const ran = runnable(command);
const committing = command.match(commit);
const { branch: pushedBranch, unpushed } = rewrites();

const gitOut = async args => {
  const result = spawnSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return result.status === 0 ? result.stdout : undefined;
};

if ((gh.test(ran) || push.test(ran)) && !(qaWorktree.test(cwd) && (await onSampleRepo(command, cwd, gitOut)))) {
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
} else if (committing) {
  const at = committing.groups.options.match(/\s-C\s+(?<dir>\S+)/);
  const dir = at ? resolve(cwd, unquote(at.groups.dir)) : cwd;
  const all = /(?:^|\s)(?:-[a-zA-Z]*a[a-zA-Z]*|--all)(?:\s|$)/.test(command.slice(committing.index));
  const added = /(?:^|[\s;&|(`])git(?:\s+-[cC]\s+\S+|\s+--?[\w-]+(?:=\S+)?)*\s+add(?:\s|$)/.test(command.slice(0, committing.index));
  const message = commitMessage(dir);
  if (message !== undefined && !/^\s*Red:/m.test(message) && stagedSpec(dir, all, added)) {
    deny(
      "You're committing a spec. Did you watch it fail on its assertion? Add a `Red:` section to the message quoting the failure. If it has no behaviour to go red, say why under `Red:`.",
    );
  }
}
