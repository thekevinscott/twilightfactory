import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { AgentDefinition, StartAgent } from "./agent-host.js";

const cli = fileURLToPath(new URL("./cli.js", import.meta.url));

// Pi names the bridge's models `claude-bridge/<model>`; Claude Code takes the model alone.
const claudeModel = (model: string) => model.replace(/^claude-bridge\//, "");

const quote = (arg: string) => `'${arg.replaceAll("'", "'\\''")}'`;

// The flags that make a headless `claude` one of tf's agents: its system prompt, the tf_* tools from `tf mcp`,
// and a hook that refuses the gh CLI and direct GitHub API calls, as Pi's agent-tools does.
export const claudeArgs = (agent: AgentDefinition, cwd: string) => [
  "--print",
  "--append-system-prompt",
  agent.systemPrompt,
  "--permission-mode",
  "bypassPermissions",
  "--mcp-config",
  JSON.stringify({ mcpServers: { tf: { command: process.execPath, args: [cli, "mcp", cwd] } } }),
  "--settings",
  JSON.stringify({
    hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: `${quote(process.execPath)} ${quote(cli)} hook` }] }] },
  }),
  ...(agent.model ? ["--model", claudeModel(agent.model)] : []),
];

// On Linux the agent gets SIGTERM when tf dies, even of SIGKILL: PR_SET_PDEATHSIG through setpriv, which execs
// `claude` under the same pid. As with Pi's agents (patches/pi-subagents, #461).
const parentDeathSignal = () => {
  if (process.platform !== "linux") { return []; }
  const setpriv = ["/usr/bin/setpriv", "/bin/setpriv"].find(file => existsSync(file));
  return setpriv ? [setpriv, "--pdeathsig", "TERM", "--"] : [];
};

// Each agent is a `claude` process in its worktree, so whether one runs is read from the OS as before (agent-worktree.ts).
// It stays attached, in tf's session, so it ends with tf (#461); the next tf starts a new one in the same worktree.
// Its session is Claude Code's own, kept under that folder: `claude --continue` there opens it, to read or to message it.
export const claudeAgents = (agents: AgentDefinition[], command = "claude"): StartAgent => (name, cwd, task, onDone = () => undefined) =>
  new Promise((resolve, reject) => {
    const agent = agents.find(definition => definition.name === name);
    if (!agent) {
      reject(new Error(`no agent named ${name}`));
      return;
    }
    // The task goes on stdin: --mcp-config takes several values, so a prompt after it would be read as one.
    const [file = command, ...args] = [...parentDeathSignal(), command, ...claudeArgs(agent, cwd)];
    const child = spawn(file, args, { cwd, stdio: ["pipe", "ignore", "ignore"] });
    // A caller whose start failed runs its own clean-up, as with Pi's.
    child.once("error", error => reject(new Error(`${name}: ${error.message}`)));
    child.once("spawn", () => {
      child.stdin?.end(task);
      resolve(undefined);
    });
    child.once("exit", () => onDone());
  });
