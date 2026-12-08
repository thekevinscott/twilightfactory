import type { Octokit } from '@octokit/rest';

const split = (repo: string) => {
  const [owner = '', name = ''] = repo.split('/');
  return { owner, repo: name };
};

// GraphQL's limit on `first`.
const MOST = 100;

const waitsOnQuery = `query WaitsOn($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      body
      blockedBy(first: ${MOST}) { nodes { number } }
      parent { subIssues(first: ${MOST}) { nodes { number state } } }
    }
  }
}`;

interface WaitsOnIssue {
  body: string;
  blockedBy: { nodes: { number: number }[] };
  parent: { subIssues: { nodes: { number: number; state: string }[] } } | null;
}

// "Depends on #2", "depends on #2 and #3", "Depends on #2, #3".
export const dependsOn = (body: string): number[] =>
  [...body.matchAll(/depends on(?<list>(?:\s*(?:,|and)?\s*#\d+)+)/gi)].flatMap(({ groups }) =>
    [...(groups?.list ?? '').matchAll(/#(?<n>\d+)/g)].map(({ groups: found }) => Number(found?.n)),
  );

// How many open siblings under the same epic the issue waits on: GitHub's blocked-by relation plus "Depends on #N" in its body.
export const waitsOn = async (github: Octokit, repo: string, number: number): Promise<number> => {
  const {
    repository: { issue },
  } = await github.graphql<{ repository: { issue: WaitsOnIssue | null } }>(waitsOnQuery, { ...split(repo), number });
  if (!issue?.parent) {
    return 0;
  }
  const named = new Set([...issue.blockedBy.nodes.map(node => node.number), ...dependsOn(issue.body)]);
  return issue.parent.subIssues.nodes.filter(sibling => sibling.number !== number && sibling.state === 'OPEN' && named.has(sibling.number)).length;
};
