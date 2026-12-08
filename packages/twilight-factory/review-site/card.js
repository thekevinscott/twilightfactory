const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ESCAPES[char]);

const when = value => escapeHtml(String(value).replace('T', ' ').slice(0, 16));

const field = (label, value) => (value ? `<div><dt>${label}</dt><dd>${value}</dd></div>` : '');

const place = review => {
  if (!review.file) { return ''; }
  const at = review.line ? [review.file, review.line].join(':') : review.file;
  return `<code>${escapeHtml(at)}</code>`;
};

const status = review => {
  if (review.reviewed) { return `<p class="status">reviewed by ${escapeHtml(review.reviewedBy)} on ${when(review.reviewedOn)}</p>`; }
  if (review.pending) { return '<p class="status">marked reviewed; its PR merges into main</p>'; }
  return `<button type="button" data-mark="${escapeHtml(review.hash)}">Mark reviewed</button>`;
};

const imageUrl = (review, name) => `/api/reviews/${escapeHtml(encodeURIComponent(review.hash))}/${escapeHtml(encodeURIComponent(name))}`;

const image = (review, name) => `<img src="${imageUrl(review, name)}" alt="${escapeHtml(name)}" />`;

// An image named by a bare file name loads from the review's own folder.
const local = (review, html) =>
  html.replace(/(?<start><img\b[^>]*\bsrc=")(?<name>[^"/:?#]+)"/g, (...match) => {
    const { start, name } = match.at(-1);
    return `${start}${imageUrl(review, name)}"`;
  });

const pull = (review, pullRequest) =>
  (pullRequest
    ? `<section class="pull-request">
  <h2><a href="${escapeHtml(pullRequest.url)}">#${Number(pullRequest.number)}</a> ${escapeHtml(pullRequest.title ?? '')}</h2>
  <div class="body">${local(review, pullRequest.html)}</div>
</section>`
    : '');

// One flag as a work order: who filed it and where as the header, the comment as the body.
export const card = (review, pullRequest) => {
  const classes = ['card', `level-${Number(review.level)}`, review.reviewed && 'reviewed', review.pending && 'pending'].filter(Boolean).join(' ');
  return `<article class="${classes}">
  <header>
    <span class="stamp" title="level ${Number(review.level)}">L${Number(review.level)}</span>
    <dl>
      ${field('source', review.source && escapeHtml(review.source))}
      ${field('filed', review.created && when(review.created))}
      ${field('target', review.target && escapeHtml(review.target))}
      ${field('at', place(review))}
      ${field('commit', review.commit && `<code>${escapeHtml(review.commit.slice(0, 7))}</code>`)}
    </dl>
    ${status(review)}
  </header>
  <div class="body">${local(review, review.html)}</div>
  ${pull(review, pullRequest)}
  ${review.images.length > 0 ? `<div class="images">${review.images.map(name => image(review, name)).join('')}</div>` : ''}
</article>`;
};
