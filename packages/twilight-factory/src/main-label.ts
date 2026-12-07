import type { MainState } from "./current-state.js";
import type { TestsDueFailure } from "./tests-due.js";

// The status row's state as named fields, so an agent reads it from tf's API as the pane draws it (#1275).
export type Tone = "green" | "blue" | "orange" | "red";

export const mainLabel = ({ state, running, fixing = [], phase, dispatchFailed }: MainState & { phase?: "question" }): { label: string; tone?: Tone } => {
  if (state === "STOP" && running) { return { label: `tests running (${running})`, tone: "green" }; }
  if (state === "STOP" && fixing.length > 0) {
    const issues = `#${fixing.join(" #")}`;
    return phase === "question" ? { label: `stuck · fixer gave up on ${issues} · waiting on Kevin`, tone: "red" } : { label: `fixing ${issues}`, tone: "orange" };
  }
  if (state === "STOP") { return { label: "passing", tone: "green" }; }
  if (state === "GO" && dispatchFailed) { return { label: "tests dispatch failed", tone: "red" }; }
  if (state === "GO") { return { label: "tests due", tone: "blue" }; }
  if (state === "FILE_ISSUE") { return { label: "fixing", tone: "orange" }; }
  return { label: state };
};

export type Warning =
  | { kind: "read-only"; session: string; text: string }
  | { kind: "stale"; ms: number; text: string }
  | { kind: "behind"; commits: number; text: string }
  | { kind: "config"; text: string }
  | { kind: "deadline"; text: string }
  | ({ kind: "tests-due"; text: string } & TestsDueFailure);

// The pane shows only the fixed text; what the command said stays in the API (#835, #1302).
export const warnings = (behind: number | undefined, config: string | undefined, testsDue?: TestsDueFailure): Warning[] => [
  ...(behind ? [{ kind: "behind" as const, commits: behind, text: `main is ${behind} commit${behind === 1 ? "" : "s"} behind origin/main` }] : []),
  ...(config ? [{ kind: "config" as const, text: config }] : []),
  ...(testsDue ? [{ kind: "tests-due" as const, text: "tests_due failed", ...testsDue }] : []),
];

// The loop builds a snapshot in seconds; one older than this means it is stuck (#1238).
export const STALE_MS = 3 * 60_000;

const age = (ms: number) => (ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h`);

// Known only when a read is answered: whether the session asking may write, and how old the snapshot is (#1281).
export const answerWarnings = ({ asking, active, builtAt, now }: { asking?: string; active?: string; builtAt?: string; now: number }): Warning[] => {
  const ms = now - Date.parse(builtAt ?? "");
  return [
    ...(asking && active && asking !== active ? [{ kind: "read-only" as const, session: active, text: "read-only: another session is active" }] : []),
    ...(ms >= STALE_MS ? [{ kind: "stale" as const, ms, text: `stale: ${age(ms)} old` }] : []),
  ];
};
