import { defineWatcher, type Found } from './events.js';

// One open pull request's merge state, as GitHub's GraphQL names it.
export interface MergeState {
  number: number;
  // The head commit GitHub computed the state for, so a state read before a push isn't taken for the new head (#3572).
  head: string | null;
  mergeable: string;
  mergeStateStatus: string | null;
}

export interface MergeStates {
  pullRequests: MergeState[];
}

interface MergeStateNode {
  number: number;
  headRefOid?: string;
  mergeable: string;
  mergeStateStatus?: string;
}

const conflictsQuery = `
query Conflicts($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) { pullRequests(states: OPEN, first: 100) { nodes { number headRefOid mergeable mergeStateStatus } } }
}`;

// Every open pull request's merge state in one query: a REST read per pull request embeds the repository, which every
// push changes, so its ETag never holds (#1139). Each poll fires, so a state that returns to an earlier one still
// does; tf keeps the newest in its local copy for dirsql (#3400).
export const mergeStateWatcher = () => {
  let polls = 0;
  return defineWatcher({
    types: ['merge_states.read'],
    poll: async ({ github, repo }): Promise<Found<MergeStates>[]> => {
      const [owner = '', name = ''] = repo.split('/');
      const result = await github.graphql<{ repository?: { pullRequests: { nodes: MergeStateNode[] } } } | undefined>(conflictsQuery, { owner, repo: name });
      const nodes = result?.repository?.pullRequests.nodes ?? [];
      polls += 1;
      return [
        {
          type: 'merge_states.read',
          key: String(polls),
          data: {
            pullRequests: nodes.map(({ number, headRefOid, mergeable, mergeStateStatus }) => ({
              number,
              head: headRefOid ?? null,
              mergeable,
              mergeStateStatus: mergeStateStatus ?? null,
            })),
          },
        },
      ];
    },
  });
};
