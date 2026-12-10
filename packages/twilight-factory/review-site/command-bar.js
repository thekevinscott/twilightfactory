import { canStart, owns } from '../mod/hooks/live-marks.ts';
import { listRows, span } from '/mod-pane.js';

// The command bar under the browser pane's list, and what its keys read off the ringed row (#2104).

export const rowOf = ring => ring?.replace(/:pr$/, '');

const allIssues = issues => [...issues, ...issues.flatMap(top => top.subIssues ?? [])];

export const issueAt = (issues, ring) => (ring?.startsWith('#') ? allIssues(issues).find(({ number }) => `#${number}` === rowOf(ring)) : undefined);

export const isEpic = issue => (issue?.subIssues ?? []).length > 0;

// A failed read of the live agents answers its error instead of a list.
export const liveOf = body => (Array.isArray(body?.live) ? body.live : []);

// The mod's check (mod/hooks/issue.tsx) on the session's live agents the loop serves: an open issue that is no epic,
// with no pull request that closes it and no agent at work on it (#2144).
export const startable = (issues, issue, live) => issue !== undefined && canStart(issues, issue.number, live.some(owns(issue.number)));

// The epic `e` opens or shuts from the ringed row: the epic's own row, or a sub-issue's under it.
export const epicOf = (rows, ring) => {
  const row = rows.find(({ issue, toggle }) => !toggle && `#${issue.number}` === rowOf(ring));
  if (!row) {
    return;
  }
  if (row.epic !== undefined) {
    return row.epic;
  }
  return isEpic(row.issue) ? row.issue.number : undefined;
};

// The keys mod/hooks/command-bar.tsx lists for the ringed issue row; here every one is a button too.
const COMMANDS = [
  { key: 'a', label: () => 'start an agent', shows: row => row.startable },
  { key: 'x', label: () => 'close', shows: row => row.issue?.state === 'open' },
  { key: 'd', label: () => 'discuss', shows: row => row.issue?.asking === true },
  { key: 'e', label: row => (row.open ? 'collapse' : 'expand'), shows: row => row.epic !== undefined },
];

export const commandBar = (snapshot, open, withClosed, ring, live = []) => {
  const issue = issueAt(snapshot.issues ?? [], ring);
  if (!issue) {
    return '';
  }
  const epic = epicOf(listRows(snapshot.issues ?? [], open, withClosed), ring);
  const row = { issue, epic, open: epic !== undefined && open.has(epic), startable: startable(snapshot.issues ?? [], issue, live) };
  const shown = COMMANDS.filter(({ shows }) => shows(row));
  if (shown.length === 0) {
    return '';
  }
  const buttons = shown.map(({ key, label: text }) => {
    const hint = span('', ` ${text(row)}`, { dimColor: true });
    return `<button type="button" class="plain" data-key="${key}"><b>${key}</b>${hint}</button>`;
  });
  return `<div class="command-bar">${buttons.join('  ')}</div>`;
};

// What the mod's d sends Claude Code (mod/hooks/keys.ts); here it goes to the page's chat.
export const discussPrompt = (repo, { number, title, url, pullRequests = [] }) => {
  const base = repo ? `https://github.com/${repo}` : undefined;
  const issueUrl = url ?? (base ? `${base}/issues/${number}` : `#${number}`);
  const prs = pullRequests.map(pr => (base ? `${base}/pull/${pr}` : `#${pr}`));
  return [
    `Kevin pressed d to discuss the question tf is asking him on #${number} "${title}": ${issueUrl}`,
    ...(prs.length > 0 ? [`Pull requests that close it: ${prs.join(' ')}`] : []),
    '',
    "Read the issue, its comments (tf's question is the comment marked <!-- tf:asked -->), the pull request description and the code involved.",
    'Then explain to Kevin what is being asked and why, in a few short sentences.',
    'Link every claim: the issue comment, the pull request description, the failing run, and the exact lines of code as GitHub permalinks with #L line anchors.',
    "Don't act on the question yourself. Kevin answers it here.",
  ].join('\n');
};

const post = async (path, done, failed, tell) => {
  const answer = await fetch(path, { method: 'POST' }).catch(() => undefined);
  tell(answer?.ok ? done : failed);
};

// The mod's a and x (mod/hooks/keys.ts), through tf's loop, each told as a toast.
export const startIssue = (issue, tell, issues, live) => {
  if (issue.state === 'open' && (isEpic(issue) || startable(issues, issue, live))) {
    tell(`tf: starting #${issue.number}…`);
    void post(`/api/issues/${issue.number}/start`, `tf: claimed #${issue.number}`, `tf: couldn't claim #${issue.number}`, tell);
  }
};

export const closeIssue = (issue, tell) => {
  if (issue.state !== 'open') {
    return;
  }
  const prs = issue.pullRequests ?? [];
  const query = prs.length > 0 ? `?pullRequests=${prs.join(',')}` : '';
  tell(`tf: closing #${issue.number}…`);
  const also = prs.map(pr => ` and PR #${pr}`).join('');
  void post(`/api/issues/${issue.number}/close${query}`, `tf: closed #${issue.number}${also}`, `tf: couldn't close #${issue.number}`, tell);
};
