import type { EmitterWebhookEvent } from '@octokit/webhooks';
import type { Found } from './events.js';

// An epic's sub-issue that changed, and the epic's counts after the change.
export interface SubIssueChange {
  parent: number;
  sub: number;
  subIssues: { total: number; open: number };
}

export const SUB_ISSUE_TYPES = [
  'sub_issues.sub_issue_added',
  'sub_issues.sub_issue_removed',
  'sub_issues.sub_issue_closed',
  'sub_issues.sub_issue_reopened',
] as const;

type SubIssueType = (typeof SUB_ISSUE_TYPES)[number];

interface SubNode {
  number: number;
  state: string;
  updatedAt: string;
}

export interface SubIssuesNode {
  updatedAt: string;
  subIssues: { nodes: SubNode[] };
  parent: { number: number; subIssues: { nodes: SubNode[] } } | null;
}

// GraphQL's limit on `first`.
const MOST_SUB_ISSUES = 100;
const subs = `subIssues(first: ${MOST_SUB_ISSUES}) { nodes { number state updatedAt } }`;

// An issue's sub-issues and its parent's, aliased so it joins the poll's one GraphQL query.
export const subIssuesField = (number: number) => `s${number}: issue(number: ${number}) { updatedAt ${subs} parent { number ${subs} } }`;

// The key holds the sub-issue's `updated_at`, which a webhook payload and a poll agree on.
export const subIssueFound = (
  type: SubIssueType,
  parent: number,
  sub: { number: number; updatedAt: string },
  subIssues: SubIssueChange['subIssues'],
): Found<SubIssueChange> => ({
  type,
  key: `${parent}:${sub.number}:${sub.updatedAt}`,
  data: { parent, sub: sub.number, subIssues },
});

export const subIssueWebhook = ({
  action,
  parent_issue: parent,
  sub_issue: sub,
}: EmitterWebhookEvent<'sub_issues.sub_issue_added' | 'sub_issues.sub_issue_removed'>['payload']): Found[] => {
  if (!sub) {
    return [];
  }
  // Assumes `completed` counts every closed sub-issue, not planned too, as the poll does.
  const { total, completed } = (parent as { sub_issues_summary?: { total: number; completed: number } }).sub_issues_summary ?? { total: 0, completed: 0 };
  return [subIssueFound(`sub_issues.${action}`, parent.number, { number: sub.number, updatedAt: sub.updated_at }, { total, open: total - completed })];
};

// Each epic's sub-issues as last read, in memory, so a read fires only what changed since.
export const subIssueTracker = () => {
  const children = new Map<number, Map<number, boolean>>();
  const parentOf = new Map<number, number>();

  const diff = (parent: number, nodes: SubNode[], updated: Map<number, string>): Found[] => {
    const before = children.get(parent) ?? new Map<number, boolean>();
    const now = new Map(nodes.map(node => [node.number, node.state === 'OPEN']));
    const subIssues = { total: now.size, open: [...now.values()].filter(Boolean).length };
    const changed = nodes.flatMap(node => {
      parentOf.set(node.number, parent);
      const open = node.state === 'OPEN';
      if (!before.has(node.number)) {
        return [subIssueFound('sub_issues.sub_issue_added', parent, node, subIssues)];
      }
      if (before.get(node.number) === open) {
        return [];
      }
      return [subIssueFound(open ? 'sub_issues.sub_issue_reopened' : 'sub_issues.sub_issue_closed', parent, node, subIssues)];
    });
    const removed = [...before.keys()].filter(sub => !now.has(sub));
    for (const sub of removed) {
      if (parentOf.get(sub) === parent) {
        parentOf.delete(sub);
      }
    }
    children.set(parent, now);
    return [
      ...changed,
      ...removed.map(sub => subIssueFound('sub_issues.sub_issue_removed', parent, { number: sub, updatedAt: updated.get(sub) ?? '' }, subIssues)),
    ];
  };

  return {
    clear: () => {
      children.clear();
      parentOf.clear();
    },
    // The changed issues, plus the epics they were last seen under, which a removal changes too.
    asks: (changed: number[]): number[] => [...new Set([...changed, ...changed.flatMap(number => parentOf.get(number) ?? [])])],
    read: (repository: Record<string, unknown>, asked: number[]): Found[] => {
      const lists = new Map<number, SubNode[]>();
      const updated = new Map<number, string>();
      for (const number of asked) {
        const node = repository[`s${number}`] as SubIssuesNode | null | undefined;
        if (!node) {
          continue;
        }
        updated.set(number, node.updatedAt);
        lists.set(number, node.subIssues.nodes);
        if (node.parent) {
          lists.set(node.parent.number, node.parent.subIssues.nodes);
        }
      }
      return [...lists].flatMap(([parent, nodes]) => diff(parent, nodes, updated));
    },
  };
};
