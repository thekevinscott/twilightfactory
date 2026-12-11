import { AsyncLocalStorage } from 'node:async_hooks';
import Bottleneck from 'bottleneck';
import { isWrite, type Sent } from './request-path.js';

const lines = new Map<string, Bottleneck>();

// Specs set this lower: a spec's writes and queries go to a local proxy, and a second between each was most of its time (#2748).
const spacingMs = () => Number(process.env.TF_GITHUB_LINE_MS) || 1000;

const line = (key: string) => {
  const existing = lines.get(key);
  if (existing) {
    return existing;
  }
  const created = new Bottleneck({ maxConcurrent: 1, minTime: spacingMs() });
  lines.set(key, created);
  return created;
};

// GitHub sometimes stalls an answer, and undici waits five minutes for it. A line holds no slot that long: every write
// in the process waited behind one, so finished agents' pull requests opened minutes late (#1842).
export const stallMs = () => Number(process.env.TF_GITHUB_STALL_MS) || 30_000;

// A read someone waits on (`paced: false`) skips that line. A background client's queries keep a line of their own,
// so the loop's sweep over every worktree doesn't hold up an agent's PR by half a minute (#1324).
export const lineOf = (pool: string, paced: boolean, background: boolean, sent: Sent) => {
  if (isWrite(sent)) {
    return `${pool} writes`;
  }
  if (sent.url !== '/graphql' || !paced) {
    return;
  }
  return background ? `${pool} background queries` : `${pool} queries`;
};

// A request made from inside a line's slot, such as the app auth minting its installation token for a write, would
// wait on that slot forever (#1570). It goes out in the slot it is already in.
const inLines = new AsyncLocalStorage<ReadonlySet<string>>();

export const inLine = <T>(key: string | undefined, send: () => Promise<T>, priority = 5): Promise<T> => {
  const held = inLines.getStore() ?? new Set<string>();
  if (key === undefined || held.has(key)) {
    return send();
  }
  return line(key).schedule({ priority, expiration: stallMs() }, () => inLines.run(new Set([...held, key]), send));
};
