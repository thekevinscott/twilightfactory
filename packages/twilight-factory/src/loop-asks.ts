import { fromLoop } from './active-session.js';
import type { BugIssue } from './throughput.js';

// `tf state` and `tf status` ask tf's loop, which reads with its one client, so only the loop's client talks to GitHub (#1159).
// The session the mod runs in, so the answer says whether it may write (#1281).
export const loopSnapshot = (cwd: string, session?: string) => fromLoop(cwd, session ? `/state?session=${encodeURIComponent(session)}` : '/state');

// The mod pane's snapshot in one read, the same the review site's browser copy draws from (#2111).
export const loopPane = (cwd: string, session?: string) => fromLoop(cwd, session ? `/pane?session=${encodeURIComponent(session)}` : '/pane');

export const loopIssue = (cwd: string, number: number) => fromLoop(cwd, `/issue?number=${number}`);

export const loopIssues = async (cwd: string, { state = 'open', search }: { state?: string; search?: string }) =>
  (await fromLoop(cwd, `/issues?${new URLSearchParams({ state, ...(search === undefined ? {} : { search }) })}`)).issues as object[];

// `tf prompt` asks the loop too, so an agent start reads nothing of its own (#1403).
export const loopPrompt = async (cwd: string, kind: 'issue' | 'pr', number: number) =>
  (await fromLoop(cwd, `/prompt?kind=${kind}&number=${number}`)).prompt as string;

export const loopAgentPrompt = async (cwd: string, name: string) =>
  (await fromLoop(cwd, `/prompt?${new URLSearchParams({ kind: 'agent', name })}`)).prompt as string;

// The loop holds the checkout's one dirsql instance, so settings and scheduled agents are read and set through it (#1474).
export const loopSettings = (cwd: string) => fromLoop(cwd, '/settings');

export const loopSetSetting = async (cwd: string, key: string, value: unknown) => {
  await fromLoop(cwd, `/settings?${new URLSearchParams({ key, value: JSON.stringify(value) })}`, 'POST');
};

export const loopAgents = async (cwd: string) => (await fromLoop(cwd, '/agents')).agents as object[];

// Run now goes through the loop's route, as the review site's pane does (#2108), so the mod keeps no copy of it (#2118).
export const loopRunAgent = (cwd: string, name: string) => fromLoop(cwd, `/agents/run?${new URLSearchParams({ name })}`, 'POST');

// Flaky train failures come from the synced runs in the loop's dirsql (#3335).
export const loopFlakes = (cwd: string, since: string) => fromLoop(cwd, `/flakes?${new URLSearchParams({ since })}`);
// When each issue opened, from the loop's issue copy, for `tf throughput` (#3210).
export const loopOpenings = async (cwd: string) => (await fromLoop(cwd, '/openings')).openings as Record<string, string>;

export const loopReport = async (cwd: string) => (await fromLoop(cwd, '/status')).lines as string[];

// Main's spells of failing since `since`, from tests runs the loop reads (#3218).
export const loopFailing = async (cwd: string, since: string) =>
  (await fromLoop(cwd, `/failing?${new URLSearchParams({ since })}`)).failing as import('./failing.js').Spell[];

// `tf throughput`'s bugs come from the issue copy, which only the loop's dirsql reads (#3211).
export const loopBugIssues = async (cwd: string) => (await fromLoop(cwd, '/bug-issues')).issues as BugIssue[];
