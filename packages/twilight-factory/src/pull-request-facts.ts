import * as gh from 'twilight-gh';
import type { GitHub } from './implementors/action.js';

// What gh's events say of open pull requests, each read once when no event has said it yet (#1402).
// In memory only: a restart reads it again.
export interface PullRequestFacts {
  // Commit dates by sha.
  dates: Map<string, string | undefined>;
  // Each base branch's newest tip date.
  bases: Map<string, string | undefined>;
}

export const pullRequestFacts = (): PullRequestFacts => ({ dates: new Map(), bases: new Map() });

const later = (next: string | undefined, known: string | undefined) => known === undefined || (next !== undefined && Date.parse(next) >= Date.parse(known));

export const addHead = (facts: PullRequestFacts, { headSha, committedAt, base, baseCommittedAt }: gh.PullRequestHead) => {
  facts.dates.set(headSha, committedAt);
  if (later(baseCommittedAt, facts.bases.get(base))) {
    facts.bases.set(base, baseCommittedAt);
  }
};

// An event that lands during the read wins over it.
const remembered = async <V>(map: Map<string, V> | undefined, key: string, read: () => Promise<V>): Promise<V> => {
  if (map?.has(key)) {
    return map.get(key) as V;
  }
  const value = await read();
  if (map && !map.has(key)) {
    map.set(key, value);
  }
  return map ? (map.get(key) as V) : value;
};

export const commitDate = (github: GitHub, repo: string, sha: string, facts?: PullRequestFacts) =>
  remembered(facts?.dates, sha, () => gh.commitDate(github, repo, sha));

export const baseDate = (github: GitHub, repo: string, base: string, facts?: PullRequestFacts) =>
  remembered(facts?.bases, base, () => gh.commitDate(github, repo, base));

// Drops what no open pull request's head needs.
export const keepHeads = (facts: PullRequestFacts, heads: string[]) => {
  const kept = new Set(heads);
  for (const sha of facts.dates.keys()) {
    if (!kept.has(sha)) {
      facts.dates.delete(sha);
    }
  }
};
