import { failureRowCount } from './failure-rows';
import type { IssueDetail, Opened, Snapshot } from '../types';

// The text the pane shows for tf's state.

export const BACK = '← back';

// Cells a text takes on the terminal: an emoji drawn as one takes two.
export const cells = (text: string) => [...text].reduce((sum, char) => sum + (/\p{Emoji_Presentation}/u.test(char) ? 2 : 1), 0);

// Only a file's own +++ and --- headers go uncoloured: a wrapped row of `i++` reads +++ too.
export const diffColor = (line: string) => {
  if (/^\+(?!\+\+ (?:b\/|\/dev\/null))/.test(line)) {
    return 'diffAdded';
  }
  return /^-(?!-- (?:a\/|\/dev\/null))/.test(line) ? 'diffRemoved' : undefined;
};

// Cuts a text into pieces, the first up to `first` cells wide and the rest up to `rest`.
const cut = (text: string, first: number, rest: number) => {
  const pieces = [''];
  let width = 0;
  for (const char of text) {
    const size = cells(char);
    if (width + size > (pieces.length === 1 ? first : rest)) {
      pieces.push('');
      width = 0;
    }
    pieces[pieces.length - 1] += char;
    width += size;
  }
  return pieces;
};

// The text cut to at most `width` cells.
export const clip = (text: string, width: number) => cut(text, Math.max(0, width), Math.max(1, width))[0] ?? '';

// A text cut to `width` cells, ending in an ellipsis when cut; nothing when no room is left for it.
export const fitTo = (text: string, width: number) => {
  if (cells(text) <= width) {
    return text;
  }
  if (width < 2) {
    return '';
  }
  return `${cut(text, width - 1, width - 1)[0]}…`;
};

export const byline = ({ author, labels }: IssueDetail) => [author, ...(labels.length > 0 ? [labels.join(', ')] : [])].join(' · ');

const lines = (text: string) => text.split('\n').length;

// Claude Code opens an inline pane at a third of the terminal unless asked for more, caps it to what chat spares,
// and lets a size the person dragged or keyed win.
// The issue view's Diff tab draws this many lines at most: the host refuses a tree over 20000 nodes (#870).
export const DIFF_TAB = 1000;

// The Agent log tab's newest rows.
export const AGENT_LOG = 40;

const commentRows = (comments: IssueDetail['comments']) => comments.reduce((sum, { body }) => sum + 2 + lines(body), 0);

// Back and the tabs on one row and the rule under it, then the tab's own rows; the Issue tab opens with the title, byline and URL.
const tabRows = (issue: IssueDetail, tab: Opened['tab']) => {
  const pr = issue.pullRequest;
  if (tab === 'agent') {
    return 2 + AGENT_LOG;
  }
  if (tab === 'pr' && pr) {
    return 1 + lines(pr.body || ' ') + commentRows(pr.comments);
  }
  if (tab === 'diff' && pr) {
    return Math.min(pr.diff.length, DIFF_TAB) + 1;
  }
  if (tab === 'pr' || tab === 'diff') {
    return 1;
  }
  return 3 + lines(issue.body || ' ') + commentRows(issue.comments);
};

export const wanted = (snapshot: Snapshot, { number, issue, tab }: Opened) => {
  if (number === 0) {
    return 1 + (snapshot.issues.length > 0 ? 2 : 0) + snapshot.issues.length + failureRowCount(snapshot);
  }
  if (!issue) {
    return 3;
  }
  return 2 + tabRows(issue, tab);
};

export const cliPath = (root: string) => `${root.replace(/\/[^/]+\/?$/, '')}/dist/cli.js`;
