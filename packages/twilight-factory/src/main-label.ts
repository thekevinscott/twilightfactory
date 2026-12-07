import type { MainState } from "./current-state.js";

// The status row's state as named fields, so an agent reads it from tf's API as the pane draws it (#1275).
export type Tone = "green" | "blue" | "orange" | "red";

export const mainLabel = ({ state, running, fixing = [], phase }: MainState & { phase?: "question" }): { label: string; tone?: Tone } => {
  if (state === "STOP" && running) { return { label: `tests running (${running})`, tone: "green" }; }
  if (state === "STOP" && fixing.length > 0) {
    const issues = `#${fixing.join(" #")}`;
    return phase === "question" ? { label: `stuck · fixer gave up on ${issues} · waiting on Kevin`, tone: "red" } : { label: `fixing ${issues}`, tone: "orange" };
  }
  if (state === "STOP") { return { label: "passing", tone: "green" }; }
  if (state === "GO") { return { label: "tests due", tone: "blue" }; }
  if (state === "FILE_ISSUE") { return { label: "fixing", tone: "orange" }; }
  return { label: state };
};

export type Warning = { kind: "behind"; commits: number; text: string } | { kind: "config"; text: string };

export const warnings = (behind: number | undefined, config: string | undefined): Warning[] => [
  ...(behind ? [{ kind: "behind" as const, commits: behind, text: `main is ${behind} commit${behind === 1 ? "" : "s"} behind origin/main` }] : []),
  ...(config ? [{ kind: "config" as const, text: config }] : []),
];
