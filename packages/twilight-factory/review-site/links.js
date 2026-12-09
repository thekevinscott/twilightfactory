import { escapeHtml } from '/html.js';

// A target opens on the site's own page where it has one, in the same tab; anything else is a real link (#2107).
const GITHUB_REPO = /^https:\/\/github\.com\/[^/]+\/[^/]+/;
const GITHUB_ISSUE = /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/(?<number>\d+)\/?$/;
const URLS = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:)]/g;
const REPO_NAME = /^[\w.-]+\/[\w.-]+$/;

const sitePage = url => {
  const number = GITHUB_ISSUE.exec(url)?.groups?.number;
  return number ? `/issues/${number}/` : undefined;
};

export const linkTo = (url, inner) => {
  const page = sitePage(url);
  return page ? `<a href="${page}">${inner}</a>` : `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${inner}</a>`;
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
