// PreToolUse: only a change to the push-time signed-commit check script asks Kevin (#1337).
// Everything else goes through: #1288 runs the check on push whatever lefthook.yml says.
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";

const { tool_name: tool, tool_input: input, cwd: hookCwd } = JSON.parse(readFileSync(0, "utf8"));
const cwd = hookCwd ?? process.cwd();
const project = resolve(process.env.CLAUDE_PROJECT_DIR ?? cwd);

const checkScript = /(?:^|[\s'"=/<>])\.lefthook\/signed-commits\.sh\b/;
const readOnly = /^(?:cat|head|tail|less|grep|rg|ls|wc|diff|stat|file|bat|cd|sed)$/;
const readOnlyGit = /^(?:diff|log|show|status|blame|ls-files|ls-tree|grep|cat-file|rev-parse|add|commit)$/;
const redirect = /\d*>>?\s*(?<target>[^\s;&|]+)/g;
const heredocBody = /(<<-?\s*(['"]?)(\w+)\2[^\n]*)\n[\s\S]*?\n\3(?=\n|$)/g;

const reads = segment => {
  const words = segment
    .trim()
    .split(/\s+/)
    .filter(word => !/^\w+=/.test(word));
  if (words[0] === "sed") {
    return !words.some(word => /^(?:-[a-zA-Z]*i|--in-place)/.test(word));
  }
  if (words[0] === "git") {
    const sub = words.slice(1).find((word, i, rest) => !(word.startsWith("-") || /^-[cC]$/.test(rest[i - 1] ?? "")));
    return readOnlyGit.test(sub ?? "");
  }
  return readOnly.test(words[0] ?? "");
};

const writesCheckScript = raw => {
  const command = raw.replace(heredocBody, "$1");
  for (const { groups } of command.matchAll(redirect)) {
    if (checkScript.test(` ${groups.target.replace(/^['"]|['"]$/g, "")}`)) {
      return true;
    }
  }
  return command
    .split(/&&|\|\||[;|\n`]|\$\(/)
    .some(segment => checkScript.test(segment) && !reads(segment));
};

const asks = () => {
  if (tool === "Bash") {
    return writesCheckScript(String(input?.command ?? ""));
  }
  const file = input?.file_path ?? input?.notebook_path;
  if (typeof file !== "string") {
    return false;
  }
  const path = resolve(cwd, file);
  return path.startsWith(project + sep) && path.endsWith(`${sep}.lefthook${sep}signed-commits.sh`);
};

if (asks()) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: "This edits the push-time signed-commit check (#1337). Kevin approves it here.",
      },
    }),
  );
}
