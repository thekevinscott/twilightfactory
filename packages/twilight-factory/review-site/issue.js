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

// As the mod's: an open issue with no pull request that closes it, since tf starts the agents on those (#938).
const startable = ({ state, closingPullRequest, pullRequest }) => state === 'open' && !closingPullRequest && !pullRequest;

// One issue as the mod's issue tab shows it, with its back and start agent buttons (#2105).
export const issueView = detail => {
  const buttons = [`<button type="button" class="back" data-back>${ESC_HINT}</button>`];
  if (startable(detail)) {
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
