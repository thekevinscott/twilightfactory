import * as gh from 'twilight-gh';
import type { GitHub } from './implementors/action.js';

export const { GATE } = gh;

export interface KnownRun {
  id?: number;
  createdAt?: string;
  status: string | null;
  conclusion: string | null;
  updatedAt: string;
}

// What gh's events say of open pull requests, each read once when no event has said it yet (#1402).
// In memory only: a restart reads it again.
export interface PullRequestFacts {
  // Commit dates by sha.
  dates: Map<string, string | undefined>;
  // Each base branch's newest tip date.
  bases: Map<string, string | undefined>;
  // The newest tests.yml run on each head sha; undefined for none.
  runs: Map<string, KnownRun | undefined>;
  // The newest finished "Main is green" verdict on each head sha; undefined for none.
  gates: Map<string, gh.CheckVerdict | undefined>;
  // The gate's harness refusal by check run id; undefined for none. A finished check run's annotations never change (#1796).
  refusals: Map<string, string | undefined>;
}

export const pullRequestFacts = (): PullRequestFacts => ({ dates: new Map(), bases: new Map(), runs: new Map(), gates: new Map(), refusals: new Map() });

const later = (next: string | undefined, known: string | undefined) => known === undefined || (next !== undefined && Date.parse(next) >= Date.parse(known));

export const addHead = (facts: PullRequestFacts, { headSha, committedAt, base, baseCommittedAt }: gh.PullRequestHead) => {
  facts.dates.set(headSha, committedAt);
  if (later(baseCommittedAt, facts.bases.get(base))) {
    facts.bases.set(base, baseCommittedAt);
  }
};

// An older run's late event leaves a newer run in place.
export const addRun = (facts: PullRequestFacts, { run }: gh.PullRequestRun) => {
  const known = facts.runs.get(run.headSha);
  if (known !== undefined && known.id !== run.id && !later(run.createdAt, known.createdAt)) {
    return false;
  }
  facts.runs.set(run.headSha, {
    id: run.id,
    createdAt: run.createdAt,
    status: run.status,
    conclusion: run.conclusion,
    updatedAt: run.updatedAt ?? run.createdAt,
  });
  return true;
};

export const addCheck = (facts: PullRequestFacts, { headSha, check }: gh.PullRequestCheck) => {
  if (check.name !== GATE || !later(check.completedAt, facts.gates.get(headSha)?.completedAt)) {
    return false;
  }
  facts.gates.set(headSha, { id: check.id, conclusion: check.conclusion, completedAt: check.completedAt });
  return true;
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

export const headRun = (github: GitHub, repo: string, sha: string, facts?: PullRequestFacts) =>
  remembered<KnownRun | undefined>(facts?.runs, sha, () => gh.newestRunOn(github, repo, gh.WORKFLOW, sha));

export const gateVerdict = (github: GitHub, repo: string, sha: string, facts?: PullRequestFacts) =>
  remembered(facts?.gates, sha, () => gh.latestCheck(github, repo, sha, GATE));

export const harnessRefusal = (github: GitHub, repo: string, checkRunId: number, facts?: PullRequestFacts) =>
  remembered(facts?.refusals, String(checkRunId), () => gh.harnessRefusal(github, repo, checkRunId));

export const commitDate = (github: GitHub, repo: string, sha: string, facts?: PullRequestFacts) =>
  remembered(facts?.dates, sha, () => gh.commitDate(github, repo, sha));

export const baseDate = (github: GitHub, repo: string, base: string, facts?: PullRequestFacts) =>
  remembered(facts?.bases, base, () => gh.commitDate(github, repo, base));

// Drops what no open pull request's head needs.
export const keepHeads = (facts: PullRequestFacts, heads: string[]) => {
  const kept = new Set(heads);
  for (const map of [facts.dates, facts.runs, facts.gates]) {
    for (const sha of map.keys()) {
      if (!kept.has(sha)) {
        map.delete(sha);
      }
    }
  }
  const gates = new Set([...facts.gates.values()].map(gate => String(gate?.id)));
  for (const id of facts.refusals.keys()) {
    if (!gates.has(id)) {
      facts.refusals.delete(id);
    }
  }
};
