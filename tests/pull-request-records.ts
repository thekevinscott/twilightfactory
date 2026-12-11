// GitHub's answer to tf's PullRequestRecords query, which fills tf's local store of pull requests (#2694). The review
// site's system tab reads its pull requests from that store (#3390), so a fixture that shows it pull requests answers this.
// biome-ignore lint/security/noSecrets: a fixture's file name, not a secret.
export const RECORDS_OPERATION = 'graphql#PullRequestRecords';

export interface RecordPull {
  number: number;
  head: string;
  headSha: string;
  title?: string;
  body?: string | null;
  base?: string;
  draft?: boolean;
  conflicting?: boolean;
  state?: 'OPEN' | 'CLOSED' | 'MERGED';
  closes?: number[];
  updatedAt?: string;
}

export const pullRequestRecords = (repo: string, pulls: RecordPull[]) => ({
  data: {
    repository: {
      pullRequests: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: pulls.map(pull => ({
          number: pull.number,
          title: pull.title ?? '',
          body: pull.body ?? '',
          url: `https://github.com/${repo}/pull/${pull.number}`,
          author: { login: 'thekevinbot' },
          headRefName: pull.head,
          baseRefName: pull.base ?? 'main',
          headRefOid: pull.headSha,
          state: pull.state ?? 'OPEN',
          isDraft: pull.draft ?? false,
          mergeable: pull.conflicting ? 'CONFLICTING' : 'MERGEABLE',
          createdAt: '2026-12-01T00:00:00Z',
          updatedAt: pull.updatedAt ?? '2026-12-01T00:00:00Z',
          mergedAt: null,
          mergeCommit: null,
          closingIssuesReferences: { nodes: (pull.closes ?? []).map(number => ({ number })) },
          comments: { nodes: [] },
          reviewThreads: { nodes: [] },
        })),
      },
    },
  },
});

// The same from a REST pull list's items, as fixtures write them for `GET /pulls`.
export const recordsFromRest = (
  repo: string,
  items: { number: number; title?: string; body?: string | null; draft?: boolean; head: { ref: string; sha: string }; base?: { ref: string } }[],
  more: (number: number) => Partial<RecordPull> = () => ({}),
) =>
  pullRequestRecords(
    repo,
    items.map(item => ({
      number: item.number,
      head: item.head.ref,
      headSha: item.head.sha,
      base: item.base?.ref ?? 'main',
      draft: item.draft ?? false,
      ...(item.title === undefined ? {} : { title: item.title }),
      ...(item.body === undefined ? {} : { body: item.body }),
      ...more(item.number),
    })),
  );

interface Detail {
  title?: string;
  body?: string;
  mergeable?: string;
  closingIssuesReferences?: { nodes: { number: number }[] };
}

// The same from a fixture's REST pull list and its PullRequestDetails answer, keyed `pr<number>`.
export const recordsFromDetails = (repo: string, items: Parameters<typeof recordsFromRest>[1], details: Record<string, Detail | null | undefined>) =>
  recordsFromRest(repo, items, number => {
    const detail = details[`pr${number}`];
    return detail
      ? {
          ...(detail.title === undefined ? {} : { title: detail.title }),
          ...(detail.body === undefined ? {} : { body: detail.body }),
          conflicting: detail.mergeable === 'CONFLICTING',
          closes: detail.closingIssuesReferences?.nodes.map(({ number: issue }) => issue) ?? [],
        }
      : {};
  });

interface Listing {
  number: number;
  ref: string;
  sha: string;
  conflicting?: boolean;
}

const listings = new Map<string, { seen: Map<number, Listing>; count: number }>();

// For a fixture whose open list changes, by its folder: each call answers with every pull request listed so far, those
// no longer open closed, and a newer update so tf's store takes them again.
export const listedRecords = (fixture: string, repo: string, open: Listing[]) => {
  const listing = listings.get(fixture) ?? { seen: new Map<number, Listing>(), count: 0 };
  listings.set(fixture, listing);
  for (const pull of open) {
    listing.seen.set(pull.number, pull);
  }
  listing.count += 1;
  const openNumbers = new Set(open.map(({ number }) => number));
  const updatedAt = new Date(Date.parse('2026-12-01T00:00:00Z') + listing.count * 60_000).toISOString();
  return pullRequestRecords(
    repo,
    [...listing.seen.values()].map(pull => ({
      number: pull.number,
      title: pull.ref,
      head: pull.ref,
      headSha: pull.sha,
      conflicting: pull.conflicting ?? false,
      state: openNumbers.has(pull.number) ? ('OPEN' as const) : ('CLOSED' as const),
      updatedAt,
    })),
  );
};
