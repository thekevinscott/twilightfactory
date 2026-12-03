// tf-worker's PreToolUse hook on Bash: tf pushes and talks to GitHub for its agents, so the agent may do neither.
import { readFileSync } from "node:fs";

const { tool_input: input } = JSON.parse(readFileSync(0, "utf8"));
const command = String(input?.command ?? "");

const gh = /(?:^|[\s;&|(`])gh(?:\s|$)/;
const push = /(?:^|[\s;&|(`])git(?:\s+-[cC]\s+\S+|\s+--?[\w-]+(?:=\S+)?)*\s+push(?:\s|$)/;

if (gh.test(command) || push.test(command)) {
  process.stderr.write("tf-worker: no gh and no git push. Commit your work; tf pushes it. To say something, write comment.md next to the state file.\n");
  process.exitCode = 2;
}
