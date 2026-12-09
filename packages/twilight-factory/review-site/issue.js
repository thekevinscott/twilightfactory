import { marked } from 'marked';
import { escapeHtml } from './html.js';

const START_AGENT = 'start agent';
const ESC_HINT = 'Esc back';

const markdown = text => `<div class="markdown">${marked.parse(text || '_No description._', { async: false })}</div>`;

const byline = ({ author, labels }) => [author, ...(labels.length > 0 ? [labels.join(', ')] : [])].join(' · ');

const comment = ({ author, createdAt, body }) => {
  const by = `${author} ${createdAt.slice(0, 10)}`;
  return `<section class="comment"><h3>${escapeHtml(by)}</h3>${markdown(body)}</section>`;
};

// The mod's check (mod/hooks/issue.tsx), on the loop's pane snapshot rows: an open issue that is no epic, with no
// pull request that closes it and no agent at work on it (#938, #1028, #1276).
const startable = (issues, number) => {
  const issue = [...issues, ...issues.flatMap(top => top.subIssues ?? [])].find(listed => listed.number === number);
  const epic = (issue?.subIssues ?? []).length > 0;
  return issue?.state === 'open' && !epic && (issue.pullRequests ?? []).length === 0 && issue.status !== 'WORKING';
};

// One issue as the mod's issue view shows it in the tf pane, with its back and start agent buttons (#2105, #2119, #2120).
export const issueView = (detail, issues) => {
  const buttons = [`<button type="button" class="back" data-back>${ESC_HINT}</button>`];
  if (startable(issues, detail.number)) {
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
