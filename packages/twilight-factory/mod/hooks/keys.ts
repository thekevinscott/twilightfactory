import { atom, read } from 'claude-code';
import type { EngineInterface, Register } from 'claude-code';

import { startAgent } from './agents';
import { clearBusy, markBusy } from './busy';
import { FAILED, runOk } from './failure';
import { cliPath } from './format';
import { epicAt, toggleClosed, toggleEpic } from './epics';
import { startable } from './issue';
import { openIssue } from './issue-list';
import { PANE, TITLE, ringCell, session } from './pane';
import { refusal } from './session';
import { scheduledOpen } from './scheduled';
import { SEARCH } from './search';
import { settingsOpen } from './settings';
import { statusRowMove } from './status-row';
import { kindOf, rowOf, tableMove, toggledEpic } from './table';
import type { Arrow } from './table';
import type { Issue, Opened, Review, Snapshot } from '../types';

const review = atom({ plugin: 'tf', key: 'review' } as const, { open: false, url: '' } as Review, { shape: 'review-1' });
const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' });
const snapshot = atom({ plugin: 'tf', key: 'snapshot' } as const, { issues: [] } as Snapshot, { shape: 'snapshot-2' });

// The settings and the scheduled agents take the list's keys while open.
async function popoverOpen($: EngineInterface) {
  return (await settingsOpen($)) || (await scheduledOpen($));
}

// Up from an empty prompt takes the pane, as tf's own does, on the newest open issue or, with none, the status (#1082);
// Escape hands the keys back.
export function upKey(on: Parameters<Register>[0]) {
  on('ui.key', { component: 'Prompt', key: 'up' }, async ($, e, next) => {
    const [{ text }, { issues }] = await Promise.all([$.prompt.read(), read($, snapshot)]);
    if (text !== '' || e.ctrl || e.shift || e.meta) {
      return next(e);
    }
    const newest = issues.find(issue => issue.state !== 'closed');
    const { isPlaced } = await $.ui.open({ id: PANE, title: TITLE, focus: true });
    if (!isPlaced) {
      return next(e);
    }
    if (newest) {
      ringCell($, `#${newest.number}`);
    } else {
      void $.ui.focus({ requestId: PANE, key: 'status' });
    }
    return {};
  });
}

// The keys that act on the list's ringed row: each says whether it took the key, or it goes on to the prompt.
// One call each: Claude Code's loader refuses $ passed to a function it can't trace to the file's top level (#1173).
// `shown` says what the pane last drew, for the keys that answer without a $ read.
export function rowActionKeys(on: Parameters<Register>[0], shown: () => { listed: boolean; issues: Issue[] }) {
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'a' }, async ($, e, next) =>
    !(e.ctrl || e.meta) && (await agentKey($, session.ringed)) ? {} : next(e),
  );
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'x' }, async ($, e, next) =>
    !(e.ctrl || e.meta) && (await closeKey($, session.ringed)) ? {} : next(e),
  );
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'd' }, async ($, e, next) =>
    !(e.ctrl || e.meta) && (await discussKey($, session.ringed)) ? {} : next(e),
  );
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'e' }, async ($, e, next) =>
    !(e.ctrl || e.meta) && expandKey($, session.ringed, shown().listed, shown().issues) ? {} : next(e),
  );
}

// a on the list's row `ringed` starts an agent on that issue, as tf's own pane does, or on an epic adds claim, so tf
// runs its sub-issues (#1134). Whether the key was taken.
// The key goes on unanswered after 50 ms, which a loaded machine spends on a few $ calls in a row, so the reads run at
// once and the agent list is not awaited.
export async function agentKey($: EngineInterface, ringed: string | undefined) {
  const [shownIssue, shownReview, settingsShown, scheduledShown, { repo, issues }] = await Promise.all([
    read($, opened),
    read($, review),
    settingsOpen($),
    scheduledOpen($),
    read($, snapshot),
  ]);
  if (shownIssue.number !== 0 || shownReview.open || settingsShown || scheduledShown) {
    return false;
  }
  const issue = [...issues, ...issues.flatMap(top => top.subIssues ?? [])].find(({ number }) => `#${number}` === rowOf(ringed ?? ''));
  if (!issue) {
    return toggledEpic(ringed) !== undefined;
  }
  if (issue.state === 'open' && (issue.subIssues ?? []).length > 0) {
    void claimIssue($, issue.number);
    return true;
  }
  // Taken even when no agent starts, or the a goes on to the prompt (#938).
  void startOrSay($, repo, issues, issue).catch(() => undefined);
  return true;
}

async function startOrSay($: EngineInterface, repo: string | undefined, issues: Issue[], issue: Issue) {
  if (repo && session.cwd && startable(issues, issue.number, await $.agent.list())) {
    await startAgent($, session.cwd, issue.number);
  } else if ((issue.pullRequests ?? []).length > 0) {
    $.ui.toast(`tf: no agent: a pull request closes #${issue.number}`);
  }
}

// x on the list's row `ringed` closes that issue and the open pull requests that close it (#1057). Whether the key was taken.
export async function closeKey($: EngineInterface, ringed: string | undefined) {
  if ((await read($, opened)).number !== 0 || (await read($, review)).open || (await popoverOpen($))) {
    return false;
  }
  const { issues } = await read($, snapshot);
  const issue = [...issues, ...issues.flatMap(top => top.subIssues ?? [])].find(({ number }) => `#${number}` === rowOf(ringed ?? ''));
  if (!issue) {
    return toggledEpic(ringed) !== undefined;
  }
  if (issue.state !== 'open') {
    return true;
  }
  void closeIssue($, issue.number, issue.pullRequests ?? []);
  return true;
}

// d on a row where tf asked Kevin sends the session he talks to a prompt to explain the question (#1167). The main
// thread already renders markdown and links and keeps the history, so the pane draws no chat. Whether the key was taken.
export async function discussKey($: EngineInterface, ringed: string | undefined) {
  if ((await read($, opened)).number !== 0 || (await read($, review)).open || (await popoverOpen($))) {
    return false;
  }
  const { repo, issues } = await read($, snapshot);
  const issue = [...issues, ...issues.flatMap(top => top.subIssues ?? [])].find(({ number }) => `#${number}` === rowOf(ringed ?? ''));
  if (!issue) {
    return toggledEpic(ringed) !== undefined;
  }
  if (!issue.asking) {
    return true;
  }
  void $.prompt.submit({ text: discussPrompt(repo, issue), consent: `Pressed d on #${issue.number}` }).catch(() => undefined);
  return true;
}

export const discussPrompt = (repo: string | undefined, { number, title, url, pullRequests = [] }: Issue) => {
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

async function claimIssue($: EngineInterface, number: number) {
  markBusy($, `#${number}`);
  try {
    const refused = await refusal($, session.cwd, 'claim');
    if (refused) {
      $.ui.toast(`tf: #${number} not claimed: ${FAILED[refused]}`);
      return;
    }
    const failure = await runOk($, ['node', cliPath($.plugin.root), 'claim', String(number)], { cwd: session.cwd });
    $.ui.toast(failure ? `tf: couldn't claim #${number}: ${FAILED[failure]}` : `tf: claimed #${number}`);
  } finally {
    clearBusy($, `#${number}`);
  }
}

async function closeIssue($: EngineInterface, number: number, pullRequests: number[]) {
  markBusy($, `#${number}`);
  try {
    const refused = await refusal($, session.cwd, 'close');
    if (refused) {
      $.ui.toast(`tf: #${number} not closed: ${FAILED[refused]}`);
      return;
    }
    const failure = await runOk($, ['node', cliPath($.plugin.root), 'close', String(number), ...pullRequests.map(String)], { cwd: session.cwd });
    const prs = pullRequests.map(pr => ` and PR #${pr}`).join('');
    $.ui.toast(failure ? `tf: couldn't close #${number}: ${FAILED[failure]}` : `tf: closed #${number}${prs}`);
  } finally {
    clearBusy($, `#${number}`);
  }
}

// Enter on the list's cell `ringed`: the issue opens it, and the PR's number opens its pull request's tab (#980). Taken here, not left to the cell's onPress: a redraw that lands with the key, as the
// one after the ring moves can under load, drops the press (#758). Whether the key was taken.
export async function enterKey($: EngineInterface, ringed: string | undefined) {
  if (!(ringed && session.rows.includes(rowOf(ringed)))) {
    return false;
  }
  if ((await read($, opened)).number !== 0 || (await read($, review)).open || (await popoverOpen($))) {
    return false;
  }
  const epic = toggledEpic(ringed);
  if (epic !== undefined) {
    void toggleClosed($, epic);
    return true;
  }
  void openIssue($, Number(rowOf(ringed).slice(1)), kindOf(ringed) === 'pr' ? 'pr' : undefined);
  return true;
}

// e on an epic's row opens or closes its sub-issues (#1030). Whether the key was taken.
// `listed` and `issues` are as last drawn: $ reads here would cost the key its 50 ms under load, as for vimKey (#1985).
export function expandKey($: EngineInterface, ringed: string | undefined, listed: boolean, issues: Issue[]) {
  if (!listed) {
    return false;
  }
  const epic = epicAt(issues, ringed);
  // Taken on any other row too, or it would land in the prompt and pull the ring off the list.
  if (epic === undefined) {
    return Boolean(ringed && session.rows.includes(rowOf(ringed)));
  }
  void toggleEpic($, epic);
  return true;
}

// Where an arrow moves the ring on the status row or the list, given the keys as drawn and the list's cells by row.
// The cell it moved to, if the key was taken; not awaited, as for vimKey.
export function arrowKey($: EngineInterface, drawn: string[], table: string[][], ringed: string | undefined, key: Arrow) {
  const target = statusRowMove(drawn, ringed, key, table[0]) ?? tableMove(table, ringed, key);
  if (target && target !== ringed) {
    ringCell($, target);
  }
  return target;
}

const MOVES: Record<string, (rows: string[], at: number) => string | undefined> = {
  j: (rows, at) => (at < 0 ? undefined : rows[at + 1]),
  k: (rows, at) => (at < 0 ? undefined : rows[at - 1]),
  g: rows => rows[0],
  G: rows => rows.at(-1),
};

// j and k move the list's ring down and up a row, g and G to its first and last. The row it moved to, if the key was taken.
// `listed` says the pane draws the list with no popover over it, as last drawn: a $ read here would cost the key its
// 50 ms under load, and the key would go on unanswered with the ring left behind (#1977).
export function vimKey($: EngineInterface, ringed: string | undefined, listed: boolean, { key, shift }: { key: string; shift?: true }) {
  if (ringed === SEARCH || !listed) {
    return;
  }
  const target = MOVES[key === 'g' && shift ? 'G' : key]?.(session.rows, session.rows.indexOf(rowOf(ringed ?? '')));
  if (target === undefined || target === ringed) {
    return;
  }
  ringCell($, target);
  return target;
}
