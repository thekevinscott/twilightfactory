import { askLoop, fromLoop } from './active-session.js';
import { githubRepo } from './github-repo.js';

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

export const loopReport = async (cwd: string) => (await fromLoop(cwd, '/status')).lines as string[];

// `tf release` asks the loop to cut it, since only the loop reads the store's releases (#1474, #3397). The loop's own
// error, such as a release no longer on offer, is the command's.
export const loopRelease = async (cwd: string, sha: string) => {
  const answer = await askLoop(await githubRepo(cwd), 'POST', `/release?${new URLSearchParams({ sha })}`).catch(() => undefined);
  if (!answer) {
    throw new Error("tf's loop did not answer: start it with `tf run`");
  }
  if (answer.status !== 200 || typeof answer.body.message !== 'string') {
    throw new Error(typeof answer.body.error === 'string' ? answer.body.error : `tf's loop answered ${answer.status}`);
  }
  return answer.body.message;
};
