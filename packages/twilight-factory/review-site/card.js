import { diffView, flaggedHunk, inline } from './diff.js';
import { escapeHtml } from './html.js';

const when = value => escapeHtml(String(value).replace('T', ' ').slice(0, 16));

const github = (review, path) => (review.repo ? `https://github.com/${review.repo}/${path}` : null);

const link = (href, inner) => (href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer">${inner}</a>` : inner);

const short = sha => `<code>${escapeHtml(sha.slice(0, 7))}</code>`;

const commitLink = (review, inner) => link(review.commit && github(review, `commit/${encodeURIComponent(review.commit)}`), inner);

// `issue #N` and `pr #N` name a GitHub issue or pull request.
const sourceLink = review => {
  const match = /^(?<kind>issue|pr) #(?<number>\d+)$/.exec(review.source ?? '');
  const href = match && github(review, `${match.groups.kind === 'pr' ? 'pull' : 'issues'}/${match.groups.number}`);
  return link(href, escapeHtml(review.source));
};

const filePath = file => file.split('/').map(encodeURIComponent).join('/');

const commitNamed = review => commitLink(review, review.subject ? escapeHtml(review.subject) : 'its commit');

const pullRequest = review => {
  if (review.pr) {
    const number = Number(review.pr.number);
    return link(github(review, `pull/${number}`), `#${number} ${escapeHtml(review.pr.title)}`);
  }
  return review.commit ? `from commit ${commitNamed(review)}` : 'unknown';
};

const fileAt = review => {
  const at = review.line ? [review.file, review.line].join(':') : review.file;
  const anchor = review.line ? `#L${Number(review.line)}` : '';
  const href = review.commit && github(review, `blob/${encodeURIComponent(review.commit)}/${filePath(review.file)}${anchor}`);
  return link(href, `<code>${escapeHtml(at)}</code>`);
};

const TARGETS = {
  pr: pullRequest,
  commit: review => (review.commit ? commitNamed(review) : 'unknown commit'),
  file: review => (review.file ? fileAt(review) : 'unknown file'),
};

const subject = review =>
  `<span class="subject">${Object.hasOwn(TARGETS, review.target ?? '') ? TARGETS[review.target](review) : escapeHtml(review.target ?? 'unknown target')}</span>`;

// The flag levels as AGENTS.md defines them.
const LEVELS = [
  'changes a state machine or stored state',
  'could break tf or lose work',
  'a guess made without Kevin',
  'a workaround, a shortcut or a known gap',
  'minor, for the record',
];

const meta = review => {
  const level = Number(review.level);
  const meaning = LEVELS[level] && `<span class="meaning">${LEVELS[level]}</span>`;
  return [`<span class="stamp">L${level}</span>`, meaning, review.source && `from ${sourceLink(review)}`, subject(review)]
    .filter(Boolean)
    .join(' <span class="sep">·</span> ');
};

const evidence = review => {
  const parts = [review.created && `filed ${when(review.created)}`, review.commit && `commit ${commitLink(review, short(review.commit))}`].filter(Boolean);
  return parts.length > 0 ? `<details class="evidence"><summary>Filed and commit</summary><p>${parts.join(' <span class="sep">·</span> ')}</p></details>` : '';
};

// `siblings` are the unmarked flags from this flag's pull request, itself included (#2592).
const markAll = siblings =>
  siblings.length > 1 ? ` <button type="button" data-mark-all="${escapeHtml(siblings.join(','))}">Mark all on this pull request reviewed</button>` : '';

const status = (review, siblings = []) => {
  if (review.reviewed) {
    return `<span class="status">reviewed by ${escapeHtml(review.reviewedBy)} on ${when(review.reviewedOn)}</span>`;
  }
  if (review.pending) {
    return '<span class="status">marked reviewed; its PR merges into main</span>';
  }
  const hash = escapeHtml(review.hash);
  return `<span class="verdict"><button type="button" data-mark="${hash}" title="Records that you have read this flag.">Mark reviewed</button>${markAll(siblings)} <button type="button" data-file-issue="${hash}" title="Asks what you want changed, then opens an issue led by that and quoting this flag, and marks it reviewed.">File an issue</button></span>`;
};

// File an issue's text box: Kevin's words lead the issue, so an agent starting on it knows what is wrong (#2609).
const issueForm = (review, draft) =>
  typeof draft === 'string'
    ? `<form class="file-issue" data-issue-form="${escapeHtml(review.hash)}">
  <textarea aria-label="What should change" placeholder="What should change?" rows="4">${escapeHtml(draft)}</textarea>
  <p class="actions"><button type="submit">Submit</button> <button type="button" data-cancel-issue>Cancel</button></p>
</form>`
    : '';

const imageUrl = (review, name) => `/api/reviews/${escapeHtml(encodeURIComponent(review.hash))}/${escapeHtml(encodeURIComponent(name))}`;

const image = (review, name) => `<img src="${imageUrl(review, name)}" alt="${escapeHtml(name)}" />`;

// An image named by a bare file name loads from the review's own folder.
const local = (review, html) =>
  html.replace(/(?<start><img\b[^>]*\bsrc=")(?<name>[^"/:?#]+)"/g, (...match) => {
    const { start, name } = match.at(-1);
    return `${start}${imageUrl(review, name)}"`;
  });

const pull = (review, merged) =>
  merged
    ? `<section class="pull-request">
  <h2><a href="${escapeHtml(merged.url)}">#${Number(merged.number)}</a> ${escapeHtml(merged.title ?? '')}</h2>
  <div class="body">${local(review, merged.html)}</div>
</section>`
    : '';

// A pr flag's diff is its merge; without one it is only the flagged commit's, and the card says so.
const ownCommitOnly = (review, files, merge) =>
  review.target === 'pr' && files.length > 0 && !merge
    ? '<p class="note">No merge commit found for this pull request: showing only its flagged commit.</p>'
    : '';

const fullToggle = (files, full) =>
  files.length > 0
    ? `<p class="full-diff"><button type="button" data-full aria-expanded="${full}">${full ? 'Show only the flagged lines' : 'Show the full diff'}</button></p>`
    : '';

// A train's merge carries no title, so the header takes GitHub's (#2585).
const titled = (review, merged) =>
  review.pr && !review.pr.title && merged?.title && Number(merged.number) === Number(review.pr.number)
    ? { ...review, pr: { ...review.pr, title: merged.title } }
    : review;

// One flag as a work order: who filed it and where as the header, then the hunk it points at (the whole diff when
// full), the comment inline at the flagged line or as the body, and a pr flag's merged pull request. A non-array
// second argument is that pull request.
export const card = (flagged, second, merge = null, mergedPr = null, options = {}) => {
  const full = options.full === true;
  const [files, merged] = Array.isArray(second) ? [second, mergedPr] : [[], second ?? null];
  const review = titled(flagged, merged);
  const classes = ['card', `level-${Number(review.level)}`, review.reviewed && 'reviewed', review.pending && 'pending'].filter(Boolean).join(' ');
  return `<article class="${classes}">
  <header>
    <p class="meta">${meta(review)}</p>
    ${status(review, options.siblings)}
  </header>
  ${evidence(review)}
  ${ownCommitOnly(review, files, merge)}
  ${fullToggle(files, full)}
  ${full ? diffView(review, files, options) : flaggedHunk(review, files, options)}
  ${inline(review, files, options) ? '' : `<div class="body">${local(review, review.html)}</div>`}
  ${issueForm(review, options.draft)}
  ${pull(review, merged)}
  ${review.images.length > 0 ? `<div class="images">${review.images.map(name => image(review, name)).join('')}</div>` : ''}
</article>`;
};
