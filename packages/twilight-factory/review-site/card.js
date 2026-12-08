import { diffView, inline } from './diff.js';
import { escapeHtml } from './html.js';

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

const image = (review, name) =>
  `<img src="/api/reviews/${escapeHtml(encodeURIComponent(review.hash))}/${escapeHtml(encodeURIComponent(name))}" alt="${escapeHtml(name)}" />`;

// One flag as a work order: who filed it and where as the header, then its commit's diff, and the comment inline at
// the flagged line or as the body.
export const card = (review, files = []) => {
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
  ${diffView(review, files)}
  ${inline(review, files) ? '' : `<div class="body">${review.html}</div>`}
  ${review.images.length > 0 ? `<div class="images">${review.images.map(name => image(review, name)).join('')}</div>` : ''}
</article>`;
};
