import { escapeHtml } from '/html.js';

// An issue opens in the pane's issue view (#2119); anything else is a real link in a new tab (#2107).
const GITHUB_REPO = /^https:\/\/github\.com\/[^/]+\/[^/]+/;
const GITHUB_ISSUE = /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/(?<number>\d+)\/?$/;
const URLS = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:)]/g;
const REPO_NAME = /^[\w.-]+\/[\w.-]+$/;

export const linkTo = (url, inner) => {
  const issue = GITHUB_ISSUE.exec(url)?.groups?.number;
  return issue
    ? `<a href="${escapeHtml(url)}" data-issue="${issue}">${inner}</a>`
    : `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${inner}</a>`;
};

// Text with each URL in it made a link.
export const linked = text => {
  let html = '';
  let at = 0;
  for (const match of text.matchAll(URLS)) {
    html += escapeHtml(text.slice(at, match.index)) + linkTo(match[0], escapeHtml(match[0]));
    at = match.index + match[0].length;
  }
  return html + escapeHtml(text.slice(at));
};

// The repository's GitHub URL, from an issue's URL or the snapshot's repo.
export const repoUrl = (snapshot, issue) => {
  const fromIssue = GITHUB_REPO.exec(issue.url ?? '')?.[0];
  if (fromIssue) {
    return fromIssue;
  }
  return REPO_NAME.test(snapshot.repo ?? '') ? `https://github.com/${snapshot.repo}` : undefined;
};

// A click on a link: an issue's opens in the pane, any other goes as the browser takes it. False when it hit no link.
export const followLink = (event, show) => {
  const link = event.target.closest('a');
  if (link?.dataset.issue) {
    event.preventDefault();
    show(Number(link.dataset.issue));
  }
  return link !== null;
};
