/**
 * The review site opens an issue the way the mod's issue view does: its title, byline, body and comments, a back
 * control, and a start agent button that asks tf's loop to start one (#2105). It offers start agent exactly when the mod
 * does, from the issue rows in the loop's pane snapshot (#2120).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { askLoop, serveActiveSession } from '../../../../packages/twilight-factory/src/active-session.ts';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);
type IssueView = (detail: Record<string, unknown>, issues: Record<string, unknown>[]) => string;
const loadView = async () => ((await import(new URL('issue.js', site).href).catch(() => ({}))) as { issueView?: IssueView }).issueView;

const detail = (extra: Record<string, unknown> = {}) => ({
  number: 42,
  title: 'Open an issue in the browser',
  url: 'https://github.com/thekevinscott/twilightfactory/issues/42',
  state: 'open',
  author: 'thekevinscott',
  labels: ['mod'],
  body: 'Show it **like the mod**.',
  comments: [{ author: 'thekevinbot', createdAt: '2026-12-08T10:00:00Z', body: 'On it.' }],
  ...extra,
});

// Issue 42's row in the pane snapshot, as the loop's /pane read lists it.
const row = (extra: Record<string, unknown> = {}) => ({
  number: 42,
  title: 'Open an issue in the browser',
  state: 'open',
  status: 'UNCLAIMED',
  pullRequests: [],
  ...extra,
});

const servers: { close: () => void }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
});

/** The page's markup, built from the loop's issue read, as the mod's issue tab shows it. */
describe('The issue page', () => {
  /** An open issue nothing closes yet can take an agent, so the page offers one beside back, as the mod's view does. */
  test('shows the issue with back and start agent', async () => {
    const issueView = await loadView();
    expect(issueView).toBeTypeOf('function');
    const shown = issueView?.(detail(), [row()]) ?? '';
    expect(shown).toContain('#42 Open an issue in the browser');
    expect(shown).toContain('thekevinscott · mod');
    expect(shown).toContain('<strong>like the mod</strong>');
    expect(shown).toContain('thekevinbot 2026-12-08');
    expect(shown).toContain('On it.');
    expect(shown).toMatch(/<button[^>]*data-back[^>]*>Esc back<\/button>/);
    expect(shown).toMatch(/<button[^>]*data-start[^>]*>start agent<\/button>/);
  });

  /** A pull request that closes the issue gets its own agent from tf, so the page offers none here (#938). */
  test('offers no start agent once a pull request closes the issue', async () => {
    const issueView = await loadView();
    const shown = issueView?.(detail(), [row({ pullRequests: [43] })]) ?? '';
    expect(shown).toContain('#42 Open an issue in the browser');
    expect(shown).not.toContain('data-start');
  });

  /** A closed issue has nothing to start. */
  test('offers no start agent on a closed issue', async () => {
    const issueView = await loadView();
    expect(issueView?.(detail({ state: 'closed' }), [row({ state: 'closed', status: 'MERGED' })]) ?? 'data-start').not.toContain('data-start');
  });

  /** Agents work an epic's sub-issues, never the epic, so the mod offers none on one and neither does the page (#1028, #2120). */
  test('offers no start agent on an epic', async () => {
    const issueView = await loadView();
    const epic = row({ subIssues: [{ number: 43, title: 'A part', state: 'open', status: 'UNCLAIMED', pullRequests: [] }] });
    const shown = issueView?.(detail(), [epic]) ?? 'data-start';
    expect(shown).toContain('#42 Open an issue in the browser');
    expect(shown).not.toContain('data-start');
  });

  /** An agent already at work on the issue needs no second one, so the page offers none, as the mod doesn't (#1276, #2120). */
  test('offers no start agent while an agent works on the issue', async () => {
    const issueView = await loadView();
    const shown = issueView?.(detail(), [row({ status: 'WORKING' })]) ?? 'data-start';
    expect(shown).toContain('#42 Open an issue in the browser');
    expect(shown).not.toContain('data-start');
  });

  /** A sub-issue is found under its epic in the snapshot, as the mod finds it, and can take an agent (#2120). */
  test('offers start agent on an open sub-issue', async () => {
    const issueView = await loadView();
    const epic = { number: 7, title: 'The epic', state: 'open', status: 'UNCLAIMED', pullRequests: [], subIssues: [row()] };
    expect(issueView?.(detail(), [epic]) ?? '').toMatch(/<button[^>]*data-start[^>]*>start agent<\/button>/);
  });
});

/** The page acts through tf's loop: its start agent posts there, and the loop claims the issue. */
test("POST /issues/<N>/start on tf's loop claims that issue", async () => {
  process.env.XDG_RUNTIME_DIR = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const repo = 'thekevinscott/issue-start';
  const claimed: number[] = [];
  const reads = {
    state: async () => ({}),
    status: async () => [],
    start: async (number: number) => {
      claimed.push(number);
      return {};
    },
  };
  servers.push(serveActiveSession(repo, reads));
  await expect
    .poll(() =>
      askLoop(repo, 'GET', '/status').then(
        ({ status }) => status,
        () => undefined,
      ),
    )
    .toBe(200);

  const answer = await askLoop(repo, 'POST', '/issues/42/start');
  expect(answer.status).toBe(200);
  expect(claimed).toEqual([42]);
}, 20_000);
