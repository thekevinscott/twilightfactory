import type * as gh from 'twilight-gh';
import type { AgentRequests } from './agent-requests.js';
import type { Config } from './config.js';
import type { ConflictReactions } from './conflicts.js';
import type { Input } from './current-state.js';
import type { Blockers, IssueStatus } from './pane-issues.js';
import type { ClosedReactions } from './pull-request-events.js';
import type { Verification } from './token.js';

// tf's loop with no screen of its own: the machines, what reruns them and the pull request passes. A host draws what it reports. Pi's is extension.ts; `tf run` prints it (run.ts).
export interface Screen {
  // Nothing once signed in.
  signIn: (verification: Verification | undefined) => void;
  state: (text: string, running?: gh.Kind, fixing?: number[], lastRun?: number, timing?: { started?: string; typical?: number }) => void;
  warn: (warning: string | undefined) => void;
  issues: (issues: IssueStatus[]) => void;
  fail: (message: string) => void;
  notify: (text: string) => void;
}
// The agents stay with the host until tf starts them itself (#544).
export interface Agents {
  tend: (token: string, repo: string) => Promise<void>;
}
export interface Host {
  cwd: string;
  config?: () => Promise<Config>;
  screen: Screen;
  agents: Agents;
  afterState?: (github: ReturnType<typeof gh.client>, repo: string) => Promise<unknown>;
  // START_AGENT and STOP_AGENT, which the Claude Code mod carries out (#805). Without them no issue or pull request machine starts agents.
  agentRequests?: AgentRequests;
  // Reads what a screen's state shows, so the answers are held for it (#1391).
  readState?: (github: { github: ReturnType<typeof gh.client>; repo: string; main: Input; blockers: Blockers }) => Promise<unknown>;
  // Each machine's finished ticks, counted from 1, so a spec can wait on one ending (#2757).
  ticked?: (machine: string, count: number) => void;
  // A pull request tick watches its agent's end, so a spec knows ending the agent will be seen (#3681).
  endWatched?: (number: number) => void;
  // The loop's copy of GitHub's releases changed (#3397).
  releasesChanged?: () => void;
}
export interface Reactions {
  // Absent when the host shows no conflicts.
  conflicts?: ConflictReactions;
  closed: ClosedReactions;
  onError: (error: unknown) => void;
}
