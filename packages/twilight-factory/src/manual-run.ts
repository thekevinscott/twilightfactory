import { setTimeout as sleep } from "node:timers/promises";
import * as gh from "twilight-gh";

// How often, and how many times, tf looks for a run it dispatched from the status menu: up to a minute.
const LISTED_POLL_MS = 2000;
const LISTED_TRIES = 30;

// GitHub lists a dispatched run only seconds later, so the refresh right after the dispatch misses it (#474).
// Polls the run list until a run newer than `before` shows, then refreshes, rather than waiting out the next refresh.
const showWhenListed = async (github: ReturnType<typeof gh.client>, repo: string, before: number | undefined, show: () => void, alive: () => boolean) => {
  for (let tries = 0; tries < LISTED_TRIES && alive(); tries += 1) {
    await sleep(LISTED_POLL_MS);
    const run = await gh.lastRun(github, repo).catch(() => undefined);
    if (run && run.id !== before) {
      show();
      return;
    }
  }
};

// Dispatched like tf's own runs, so the state machine sees an ordinary run.
export const manualRun = async (token: string, app: gh.AppConfig | undefined, repo: string, kind: gh.Kind, show: () => void, alive: () => boolean) => {
  const github = gh.client(token);
  // A failed read only makes the first listed run count as new.
  const before = await gh.lastRun(github, repo).catch(() => null);
  await gh.startRun(gh.dispatchClient(token, app), repo, kind);
  show();
  void showWhenListed(github, repo, before?.id, show, alive);
};
