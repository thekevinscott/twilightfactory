import { agentTable } from './agent-table.js';

// One listener on each checkout's agent table, with each pull request it has ticked by head branch.
const endWatches = new Map<string, { heads: Map<string, number>; stop: Promise<() => void> }>();

// Without the table, the tick still delivers.
export const watchEnd = async (cwd: string, onAgentEnd: ((number: number) => void) | undefined, { head, number }: { head: string; number: number }) => {
  if (!onAgentEnd) {
    return;
  }
  let watch = endWatches.get(cwd);
  if (!watch) {
    const heads = new Map<string, number>();
    const stop = agentTable(cwd).then(({ onEnd }) =>
      onEnd(({ worktree, kind }) => {
        const ended = heads.get(worktree);
        if (kind === 'pr' && ended !== undefined) {
          onAgentEnd(ended);
        }
      }),
    );
    const started = { heads, stop };
    watch = started;
    endWatches.set(cwd, started);
    stop.catch(() => {
      if (endWatches.get(cwd) === started) {
        endWatches.delete(cwd);
      }
    });
  }
  watch.heads.set(head, number);
  await watch.stop.catch(() => undefined);
};

export const stopAgentEndWatches = () => {
  for (const { stop } of endWatches.values()) {
    void stop.then(
      unwatch => unwatch(),
      () => undefined,
    );
  }
  endWatches.clear();
};
