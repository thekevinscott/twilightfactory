// tf-worker's PreToolUse hook on Bash: tf pushes and talks to GitHub for its agents, so the agent may do neither.
// A commit that stages a spec, or adds one earlier in the same command, must say under Red: that the agent watched it fail (#924). The answer is trusted; nothing runs.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const { tool_input: input, cwd: hookCwd } = JSON.parse(readFileSync(0, "utf8"));
const command = String(input?.command ?? "");
const cwd = hookCwd ?? process.cwd();

const gh = /(?:^|[\s;&|(`])gh(?:\s|$)/;
const push = /(?:^|[\s;&|(`])git(?:\s+-[cC]\s+\S+|\s+--?[\w-]+(?:=\S+)?)*\s+push(?:\s|$)/;
const commit = /(?:^|[\s;&|(`])git(?<options>(?:\s+-[cC]\s+\S+|\s+--?[\w-]+(?:=\S+)?)*)\s+commit(?:\s|$)/;
const heredoc = /<<-?\s*(?<quote>["']?)(?<tag>\w+)\k<quote>[^\n]*\n(?<body>[\s\S]*?)\n\s*\k<tag>\s*(?:\n|$)/g;
const messageFlag = /(?:^|\s)(?:-[a-zA-Z]*m|--message)(?:=|\s*)(?<value>"(?:[^"\\]|\\.)*"|'[^']*'|[^\s;&|]+)/g;
const fileFlag = /(?:^|\s)(?:-[a-zA-Z]*F|--file)(?:=|\s*)(?<value>"[^"]*"|'[^']*'|[^\s;&|<]+)/g;
const spec = /^tests\/specs\/.*\.test\.ts$/;

const deny = message => {
  process.stderr.write(`${message}\n`);
  process.exitCode = 2;
};

const unquote = value => value.replace(/^(?<q>["'])(?<inner>[\s\S]*)\k<q>$/, "$<inner>");

const git = (dir, args) => {
  try {
    return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
};

const stagedSpec = (dir, all, added) => {
  const staged = git(dir, ["diff", "--cached", "--name-only", "--diff-filter=AM"]);
  const tracked = all || added ? git(dir, ["diff", "--name-only", "--diff-filter=M"]) : "";
  const untracked = added ? git(dir, ["ls-files", "--others", "--exclude-standard"]) : "";
  return `${staged}\n${tracked}\n${untracked}`.split("\n").some(file => spec.test(file));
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
    if (match.groups.value !== "-" && existsSync(file)) {
      parts.push(readFileSync(file, "utf8"));
    }
  }
  return parts.length > 0 ? parts.join("\n") : undefined;
};

const committing = command.match(commit);

if (gh.test(command) || push.test(command)) {
  deny("tf-worker: no gh and no git push. Commit your work; tf pushes it. To say something, write comment.md next to the state file.");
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
