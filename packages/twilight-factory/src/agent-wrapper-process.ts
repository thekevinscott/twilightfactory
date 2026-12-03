// Runs as its own process, so the state file is kept even when tf restarts mid-run. Node runs it as .ts in the specs,
// so it imports nothing but node.
import { spawn } from "node:child_process";
import { openSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const { stateFile, seen, command } = JSON.parse(process.argv[2] ?? "") as { stateFile: string; seen?: string; command: string[] };

const update = (change: object) => {
  const state = JSON.parse(readFileSync(stateFile, "utf8")) as object;
  writeFileSync(stateFile, `${JSON.stringify({ ...state, ...change })}\n`);
};

const log = openSync(path.join(path.dirname(stateFile), "agent.log"), "a");
const [file = "", ...args] = command;
const agent = spawn(file, args, { stdio: ["ignore", log, log] });
agent.on("error", () => {
  process.exitCode = 1;
});
agent.on("spawn", () => {
  update({ state: "working", pid: agent.pid, seen });
  process.stdout.write("started\n");
});
// An agent that fails stays working with a dead pid, so the machine starts it again.
agent.on("exit", code => {
  if (code === 0) { update({ state: "complete" }); }
});
