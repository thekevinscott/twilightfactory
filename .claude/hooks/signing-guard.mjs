// PreToolUse: any change to the signed-commit check, its hook install or this guard asks Kevin first (#1286).
// Reads and commits that only mention those paths go through; anything else that names them asks.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const { tool_name: tool, tool_input: input, cwd: hookCwd } = JSON.parse(readFileSync(0, "utf8"));
const cwd = hookCwd ?? process.cwd();

const hookFile =
  /(?:^|[\s'"=/])(?:\.?lefthook(?:-local)?\.(?:ya?ml|jsonc?|toml)|\.lefthook(?:-local)?\/|\.git\/hooks(?:\/|\b)|\.claude\/settings(?:\.local)?\.json|\.claude\/hooks\/signing-guard\.mjs)/;
const skipsHooks =
  /\bLEFTHOOK(?:_[A-Z]+)?=|--no-verify\b|core\.hooksPath|\bjust\s+install\b|\blefthook\s+(?:install|uninstall|add)\b|\blefthook\b[^;&|\n]*\s(?:--config|-c)\b|\bgit\b[^;&|\n]*\scommit\b[^;&|\n]*\s-[a-zA-Z]*n[a-zA-Z]*\b/;
const readOnly = /^(?:cat|head|tail|less|grep|rg|ls|wc|diff|stat|file|bat|cd)$/;
const readOnlyGit = /^(?:diff|log|show|status|blame|ls-files|ls-tree|grep|cat-file|rev-parse|add|commit)$/;
const redirect = /\d*>>?\s*(?<target>\S+)/g;

const reads = segment => {
  const words = segment
    .trim()
    .split(/\s+/)
    .filter(word => !/^\w+=/.test(word));
  if (words[0] === "git") {
    const sub = words.slice(1).find((word, i, rest) => !(word.startsWith("-") || /^-[cC]$/.test(rest[i - 1] ?? "")));
    return readOnlyGit.test(sub ?? "");
  }
  return readOnly.test(words[0] ?? "");
};

const writesHookFile = command => {
  if (!hookFile.test(command)) {
    return false;
  }
  for (const { groups } of command.matchAll(redirect)) {
    if (!/^(?:\/dev\/null|&\d)$/.test(groups.target)) {
      return true;
    }
  }
  return !command.split(/&&|\|\||[;|\n`]|\$\(/).every(reads);
};

const asks = () => {
  if (tool === "Bash") {
    const command = String(input?.command ?? "");
    return skipsHooks.test(command) || writesHookFile(command);
  }
  const file = input?.file_path ?? input?.notebook_path;
  return typeof file === "string" && hookFile.test(resolve(cwd, file));
};

if (asks()) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "This changes or skips the signed-commit check (#1286). Kevin approves it here.",
      },
    }),
  );
}
