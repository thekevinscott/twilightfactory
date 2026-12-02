// Polls the open issue list's ETag and calls `onChange` when it moves, so a new issue or PR shows within seconds
// rather than at the next refresh (#441). The tag only triggers a refresh, which still reads everything from GitHub;
// a missed change or a restart changes nothing, since the regular refresh still runs.
// Webhooks were the other way: `gh webhook forward` needs repo admin and allows one forwarder per repo, and a relay
// such as smee needs a registered hook. A 304 costs no rate limit, so the poll is nearly free.
export const issueWatch = (read: () => Promise<string | undefined>, onChange: () => void, every: number) => {
  let last: string | undefined;
  let busy = false;
  const tick = async () => {
    if (busy) { return; }
    busy = true;
    try {
      const tag = await read();
      // No ETag, no way to tell a change; the regular refresh covers it.
      if (tag !== undefined && last !== undefined && tag !== last) { onChange(); }
      if (tag !== undefined) { last = tag; }
    } catch {
      // The regular refresh reports GitHub's errors, rate limits included.
    } finally {
      busy = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), every);
  return { stop: () => clearInterval(timer) };
};
