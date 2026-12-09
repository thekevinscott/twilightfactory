import { marked } from 'marked';
import { canStart, owns } from '../mod/hooks/live-marks.ts';
import { escapeHtml } from './html.js';

const START_AGENT = 'start agent';
const ESC_HINT = 'Esc back';

const markdown = text => `<div class="markdown">${marked.parse(text || '_No description._', { async: false })}</div>`;

const byline = ({ author, labels }) => [author, ...(labels.length > 0 ? [labels.join(', ')] : [])].join(' · ');

const comment = ({ author, createdAt, body }) => {
  const by = `${author} ${createdAt.slice(0, 10)}`;
  return `<section class="comment"><h3>${escapeHtml(by)}</h3>${markdown(body)}</section>`;
};

// One issue as the mod's issue view shows it in the tf pane, with its back and start agent buttons (#2105, #2119, #2120).
// Start agent shows by the mod's check (mod/hooks/issue.tsx), on the session's live agents the loop serves,
// or the row's own WORKING status (#1276, #2144).
export const issueView = (detail, issues, live = []) => {
  const buttons = [`<button type="button" class="back" data-back>${ESC_HINT}</button>`];
  const listed = [...issues, ...issues.flatMap(top => top.subIssues ?? [])].find(row => row.number === detail.number);
  const working = listed?.status === 'WORKING' || live.some(owns(detail.number));
  if (canStart(issues, detail.number, working)) {
    buttons.push(`<button type="button" class="start" data-start>${START_AGENT}</button>`);
  }
  const heading = `#${detail.number} ${detail.title}`;
  return [
    `<nav class="issue-buttons">${buttons.join('')}</nav>`,
    `<h2>${escapeHtml(heading)}</h2>`,
    `<p class="byline">${escapeHtml(byline(detail))}</p>`,
    `<p class="byline"><a href="${escapeHtml(detail.url)}" target="_blank" rel="noreferrer">${escapeHtml(detail.url)}</a></p>`,
    markdown(detail.body),
    ...detail.comments.map(comment),
  ].join('');
};
