import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as gh from "twilight-gh";
import type { Config } from "./config.js";
import type { issueAgents } from "./issue-agent.js";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const issueList = (issues: number[]) => issues.map(issue => `#${issue}`).join(", ");

// Auto mode (#306): each refresh fills the free agent slots from the issues GitHub says are ready.
// Whether it is on lives in .twilightfactory.toml; what it keeps is for the screen only.
export const autoAgents = (
  dispatched: ReturnType<typeof issueAgents>,
  // Every agent at work, the fixer's and resolvers' too: they all share the box's memory.
  busy: () => number,
  notice: (numbers: number[], text: string) => void,
) => {
  // One pass at a time, so overlapping refreshes can't both count the same free slot.
  let pass: Promise<void> | undefined;
  const reported = new Set<string>();
  // Each wait shows once on its row: auto mode reports the order it follows rather than guessing at one.
  const reportWaits = (waiting: gh.AutoQueue["waiting"]) => {
    for (const { number, on } of waiting) {
      const text = `auto: waits on ${issueList(on)}`;
      if (!reported.has(`${number} ${text}`)) { notice([number], text); }
      reported.add(`${number} ${text}`);
    }
  };
  const fillSlots = async (ctx: ExtensionContext, github: ReturnType<typeof gh.client>, repo: string, ready: number[], max: number) => {
    const fresh = ready.filter(number => dispatched.phase(number) === undefined).slice(0, Math.max(0, max - busy()));
    for (const number of fresh) {
      await dispatched.dispatch(ctx.cwd, github, repo, number).catch((error: unknown) => ctx.ui.notify(`tf: agent on #${number}: ${message(error)}`, "warning"));
    }
  };
  return (ctx: ExtensionContext, github: ReturnType<typeof gh.client>, repo: string, settings: Config["agents"]) => {
    if (!settings.auto || pass) { return; }
    pass = gh.autoQueue(github, repo, settings.skip_labels)
      .then(queue => {
        reportWaits(queue.waiting);
        return fillSlots(ctx, github, repo, queue.ready, settings.max_running);
      })
      .finally(() => {
        pass = undefined;
      });
    return pass;
  };
};
