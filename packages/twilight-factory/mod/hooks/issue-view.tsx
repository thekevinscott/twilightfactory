import { atom, read, update } from 'claude-code';
import type { AgentInfo, EngineInterface, Register } from 'claude-code';

import { askStart } from './agents';
import { denied, FAILED } from './failure';
import { AGENT_LOG } from './format';
import { type AgentLog, issueView, startable, tabs } from './issue';
import { owns } from './live-marks';
import { PANE, resize, session } from './pane';
import type { Render$, Ui } from './pane';
import { closeReview, copyReview } from './review';
import { REVIEW_ROW, reviewView } from './review-view';
import { isSettingInput } from './settings';
import { issueWorktree } from './worktree';
import type { Opened, Review, Snapshot, Tab } from '../types';

const opened = atom({ plugin: 'tf', key: 'opened' } as const, { number: 0 } as Opened, { shape: 'opened-1' });
const snapshot = atom({ plugin: 'tf', key: 'snapshot' } as const, { issues: [] } as Snapshot, { shape: 'snapshot-2' });
const review = atom({ plugin: 'tf', key: 'review' } as const, { open: false, url: '' } as Review, { shape: 'review-1' });

const listedIssue = ({ issues }: Snapshot, number: number) => [...issues, ...issues.flatMap(top => top.subIssues ?? [])].find(each => each.number === number);

async function closeIssue($: EngineInterface) {
  await update($, opened, () => ({ number: 0 }));
  await resize($);
}

// Escape, or a click on its hint, leaves the issue view, as in tf's own.
async function back($: EngineInterface) {
  await closeIssue($);
}

// The key goes on unanswered after 50 ms, so back is not awaited.
export function backKeys(on: Parameters<Register>[0]) {
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'escape' }, async ($, e, next) => {
    if (session.over !== 'issue') {
      return next(e);
    }
    void back($);
    return {};
  });
  // Left and right step through the tabs (#1019); left from the first is back. Passed on, Claude Code takes left to
  // background the session. In a settings input they move its cursor.
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'left' }, async ($, e, next) => {
    if (session.over !== 'issue' || isSettingInput(session.ringed)) {
      return next(e);
    }
    void stepTab($, -1);
    return {};
  });
  on('ui.key', { component: 'Pane', requestId: PANE, key: 'right' }, async ($, e, next) => {
    if (session.over !== 'issue' || isSettingInput(session.ringed)) {
      return next(e);
    }
    void stepTab($, 1);
    return {};
  });
}

// Right stops on the last tab.
async function stepTab($: EngineInterface, step: 1 | -1) {
  const { number, issue: detail, tab = 'issue' } = await read($, opened);
  const pullRequests = listedIssue(await read($, snapshot), number)?.pullRequests ?? [];
  const shown = tabs(detail, pullRequests, (await $.agent.list()).find(owns(number))).map(each => each.tab);
  const next = shown[shown.indexOf(tab) + step];
  if (next) {
    return pickTab($, next);
  }
  if (step === -1) {
    return closeIssue($);
  }
}

const firstLine = (text: string) => text.trim().split('\n')[0] ?? '';

// What a tool call worked on, where its input names it.
const subject = (input: Record<string, unknown>) => {
  const named = input.command ?? input.file_path ?? input.pattern ?? input.description;
  return typeof named === 'string' ? ` ${firstLine(named)}` : '';
};

async function agentLog($: Render$, agent: AgentInfo, number: number): Promise<AgentLog> {
  const worktree = session.cwd ? issueWorktree(session.cwd, number) : agent.cwd;
  const messages = await $.session.messages({ agentId: agent.id, last: AGENT_LOG });
  if ('deny' in messages) {
    return { worktree, rows: ["couldn't read the agent's log"] };
  }
  const rows = messages.flatMap(({ role, text, toolUses }) =>
    (text.trim() ? [`${role === 'user' ? '> ' : ''}${firstLine(text)}`] : []).concat(toolUses.map(({ tool, input }) => `· ${tool}${subject(input)}`)),
  );
  return { worktree, rows: rows.slice(-AGENT_LOG) };
}

async function pickTab($: EngineInterface, tab: Tab) {
  await update($, opened, last => ({ ...last, tab }));
  await resize($);
}

// One issue, drilled into from the list, until Escape or Left.
export async function openedIssue($: Render$, ui: Ui, shown: Snapshot, shownIssue: Opened, columns: number) {
  const { number, tab } = shownIssue;
  const agents = await $.agent.list();
  const agent = agents.find(owns(number));
  // Enter goes into the agent's session, as in tf's own issue view.
  const enter = async () => {
    if (!agent) {
      return;
    }
    const { deny } = await $.ui.view({ agentId: agent.id });
    if (deny) {
      $.ui.toast(`tf: couldn't open the agent: ${FAILED[denied($, agent.id, deny)]}`);
    }
  };
  const start = startable(shown.issues, number, agents) && shown.repo ? number : undefined;
  const startHere = start === undefined ? undefined : () => askStart(start);
  const listed = listedIssue(shown, number);
  const log = agent && tab === 'agent' ? await agentLog($, agent, number) : undefined;
  const element = issueView(
    ui,
    shownIssue,
    listed?.pullRequests ?? [],
    agent,
    log,
    { pick: each => pickTab($, each), startHere, back: () => back($), enter },
    columns,
  );
  return { element, start };
}

// The review or an opened issue take the pane over until back, as tf's own take its window: a pane opened
// from a press here would open behind this one. `start` is the issue its start agent would start, for the a key.
// `row` is the review's buttons in drawn order, which left and right walk.
export async function takeover(
  $: Render$,
  ui: Ui,
  shown: Snapshot,
  columns: number,
): Promise<{ element: JSX.Element; start?: number; row?: string[]; kind: 'review' | 'issue' } | undefined> {
  const shownReview = await read($, review);
  if (shownReview.open) {
    return {
      element: reviewView(
        ui,
        shownReview.url,
        () => closeReview($),
        () => copyReview($, shownReview.url),
      ),
      row: REVIEW_ROW,
      kind: 'review',
    };
  }
  const shownIssue = await read($, opened);
  const issue = shownIssue.number === 0 ? undefined : await openedIssue($, ui, shown, shownIssue, columns);
  return issue && { ...issue, kind: 'issue' };
}
