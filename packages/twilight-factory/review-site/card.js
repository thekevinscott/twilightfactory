import { diffView, flaggedHunk } from './diff.js';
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

// The level's meaning is folded below: Kevin makes the call from the flag itself (#2924).
const meta = review => {
  const level = Number(review.level);
  return [`<span class="stamp">L${level}</span>`, review.source && `from ${sourceLink(review)}`, subject(review)]
    .filter(Boolean)
    .join(' <span class="sep">·</span> ');
};

const filed = review => {
  const level = Number(review.level);
  const parts = [
    LEVELS[level] && `L${level}: <span class="meaning">${LEVELS[level]}</span>`,
    review.created && `filed ${when(review.created)}`,
    review.commit && `commit ${commitLink(review, short(review.commit))}`,
  ].filter(Boolean);
  return parts.length > 0
    ? `<details class="evidence"><summary>Level, filed and commit</summary><p>${parts.join(' <span class="sep">·</span> ')}</p></details>`
    : '';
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

// The pull request's body, folded under the evidence.
const pull = (review, merged, open) =>
  merged
    ? `<details class="pull-request-body" data-keep="pull-request"${open ? ' open' : ''}>
  <summary>Pull request body</summary>
  <section class="pull-request">
    <h3><a href="${escapeHtml(merged.url)}">#${Number(merged.number)}</a> ${escapeHtml(merged.title ?? '')}</h3>
    <div class="body">${local(review, merged.html)}</div>
  </section>
</details>`
    : '';

// A pr flag's diff is its merge; without one it is only the flagged commit's, and the card says so.
const ownCommitOnly = (review, files, merge) =>
  review.target === 'pr' && files.length > 0 && !merge
    ? '<p class="note">No merge commit found for this pull request: showing only its flagged commit.</p>'
    : '';

const fullToggle = full => `<button type="button" data-full aria-expanded="${full}">${full ? 'Show only the flagged lines' : 'Show the full diff'}</button>`;

// A train's merge carries no title, so the header takes GitHub's (#2585).
const titled = (review, merged) =>
  review.pr && !review.pr.title && merged?.title && Number(merged.number) === Number(review.pr.number)
    ? { ...review, pr: { ...review.pr, title: merged.title } }
    : review;

const hiddenToggle = showHidden =>
  `<label class="show-hidden"><input type="checkbox" data-show-hidden${showHidden ? ' checked' : ''} /> show dot paths, such as .tf/ and .github/</label>`;

// The diff behind one toggle, so the card leads with its point rather than its controls (#2586).
const evidence = (review, files, merge, options) => {
  if (files.length === 0) {
    return '';
  }
  const full = options.full === true;
  return `<details class="evidence-diff" data-keep="evidence"${options.evidence ? ' open' : ''}>
  <summary>Evidence: the diff</summary>
  ${ownCommitOnly(review, files, merge)}
  <p class="evidence-controls">${fullToggle(full)}${hiddenToggle(options.showHidden === true)}</p>
  ${full ? diffView(review, files, options) : flaggedHunk(review, files, options)}
</details>`;
};

// What the card is about: the pull request the flag came from, else its commit, else who filed it.
const title = (review, merged) => review.pr?.title || merged?.title || review.subject || review.source || 'Flag';

const CHANGED = /<section class="flag-part" data-part="changed">\s*<h4>Changed<\/h4>\s*(?<inner>[\s\S]*?)<\/section>\s*/;
const CHECK = /<aside class="flag-check" data-part="check">[\s\S]*?<\/aside>\s*/;

// A labeled flag (#2593) leads with what changed, with what to check right under it, so the card first says what Kevin
// is judging (#2924), and the title shows only in the header. Older flags lead with the title.
const lead = (review, merged) => {
  const html = review.html ?? '';
  const changed = CHANGED.exec(html);
  const check = CHECK.exec(html);
  if (!(changed?.groups && check)) {
    return { heading: escapeHtml(title(review, merged)), body: html };
  }
  const inner = changed.groups.inner.trim();
  const heading = /^<p>(?<text>[\s\S]*?)<\/p>$/.exec(inner)?.groups?.text ?? inner;
  return { heading, body: `${check[0]}${html.replace(changed[0], '').replace(check[0], '')}` };
};

// One flag, top-down: what it is about, the comment, where it came from, the actions, then the level, the evidence
// and the pull request's body, all folded. A non-array second argument is the merged pull request.
export const card = (flagged, second, merge = null, mergedPr = null, options = {}) => {
  const [files, merged] = Array.isArray(second) ? [second, mergedPr] : [[], second ?? null];
  const review = titled(flagged, merged);
  const classes = ['card', `level-${Number(review.level)}`, review.reviewed && 'reviewed', review.pending && 'pending'].filter(Boolean).join(' ');
  const { heading, body } = lead(review, merged);
  return `<article class="${classes}">
  <h2 class="title">${heading}</h2>
  <div class="body">${local(review, body)}</div>
  ${review.images.length > 0 ? `<div class="images">${review.images.map(name => image(review, name)).join('')}</div>` : ''}
  <header>
    <p class="meta">${meta(review)}</p>
  </header>
  <p class="actions">${status(review, options.siblings)}</p>
  ${issueForm(review, options.draft)}
  ${filed(review)}
  ${evidence(review, files, merge, options)}
  ${pull(review, merged, options.pullRequest === true)}
</article>`;
};
