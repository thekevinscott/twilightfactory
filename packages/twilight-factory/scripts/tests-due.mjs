#!/usr/bin/env node
// tf's default tests_due command (#1301). Reads tf's JSON on stdin and prints true when tests on main are due: no run in
// progress, new commits on main since the last run, and that run started at least the wait ago. Imports nothing of tf's.
// Usage: tests-due.mjs [wait], where wait is a number with s, m or h; 60m by default.
import { readFileSync } from "node:fs";

const UNITS = { s: 1000, m: 60_000, h: 3_600_000 };
const parsed = /^(?<amount>\d+(?:\.\d+)?)(?<unit>[smh])$/.exec(process.argv[2] ?? "60m")?.groups;
if (parsed) {
  const wait = Number(parsed.amount) * UNITS[parsed.unit];
  const { inProgress, lastRun, newCommits } = JSON.parse(readFileSync(0, "utf8"));
  const waited = !lastRun || Date.now() - Date.parse(lastRun.startedAt) >= wait;
  process.stdout.write(`${!inProgress && newCommits > 0 && waited}\n`);
} else {
  process.stderr.write(`tests-due: wait must look like 60m, not ${process.argv[2]}\n`);
  process.exitCode = 2;
}
