#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { enableCompileCache } from "node:module";
import { homedir } from "node:os";
import path from "node:path";

// Static imports compile before this module's body runs, so the rest of tf loads after the cache is on.
// Not Node's default under the shared tmpdir: a directory there made by another user is not writable.
enableCompileCache(path.join(process.env.XDG_CACHE_HOME || path.join(homedir(), ".cache"), "twilightfactory", "compile-cache"));

// An after_pull that failed partway leaves tf's packages half rebuilt, and the loop would crash on every start
// before it could pull or build again (#1176). So a loop whose code fails to load rebuilds before it exits.
const rebuild = async () => {
  const command = (await import("./config.js").then(({ loadConfig }) => loadConfig(process.cwd())).catch(() => undefined))?.after_pull;
  if (!command) { return; }
  process.stderr.write(`tf: its code failed to load; running after_pull: ${command}\n`);
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  // The mod reads the loop's stdout for its lines, so the build's output goes to stderr.
  spawnSync("sh", ["-c", command], { cwd: root, stdio: ["ignore", 2, 2] });
};

try {
  await import("./main.js");
} catch (error) {
  if (process.argv[2] === "run") { await rebuild().catch(() => undefined); }
  throw error;
}
