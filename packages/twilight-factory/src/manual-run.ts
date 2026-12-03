import { setTimeout as sleep } from "node:timers/promises";
import * as gh from "twilight-gh";

// How often, and for how long, tf looks for a run it dispatched from the status menu: up to a minute.
const LISTED_POLL_MS = 2000;
const LISTED_MS = 60_000;

type Runs = AsyncIterator<gh.Run | null>;

const within = async (runs: Runs, ms: number) =>
  Promise.race([runs.next().then(({ done, value }) => (done ? undefined : { value })), sleep(ms).then(() => undefined)]);

// GitHub lists a dispatched run only seconds later, so the refresh right after the dispatch misses it (#474).
// Listens for a run newer than `before`, then refreshes, rather than waiting out the next refresh.
const showWhenListed = async (runs: Runs, before: number | undefined, show: () => void, alive: () => boolean) => {
  const until = Date.now() + LISTED_MS;
  while (alive() && Date.now() < until) {
    const next = await within(runs, Math.min(LISTED_POLL_MS, until - Date.now()));
    if (next?.value && next.value.id !== before) {
      show();
      return;
    }
  }
};

// Dispatched like tf's own runs, so the state machine sees an ordinary run.
export const manualRun = async (token: string, app: gh.AppConfig | undefined, repo: string, kind: gh.Kind, show: () => void, alive: () => boolean) => {
  const source = new gh.GH({ github: gh.client(token), repo, interval: LISTED_POLL_MS, onError: () => undefined });
  const runs = gh.stream(source, "main.run");
  try {
    // A failed first read only makes the first listed run count as new.
    const before = (await within(runs, LISTED_POLL_MS))?.value?.id;
    await gh.startRun(gh.dispatchClient(token, app), repo, kind);
    show();
    void showWhenListed(runs, before, show, alive).finally(() => {
      void runs.return?.();
      void source.stop();
    });
  } catch (error) {
    void runs.return?.();
    void source.stop();
    throw error;
  }
};
