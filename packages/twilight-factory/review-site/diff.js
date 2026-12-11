import { escapeHtml } from './html.js';

const STEP = 10;

// The numbers each side's next line would take after the hunk.
const end = hunk => ({
  old: hunk.oldStart + hunk.lines.filter(line => line.kind !== 'add').length,
  new: hunk.newStart + hunk.lines.filter(line => line.kind !== 'del').length,
});

const hiddenAbove = (file, index) => file.hunks[index].newStart - (index > 0 ? end(file.hunks[index - 1]).new : 1);

const hiddenBelow = (file, index) => (file.hunks[index + 1]?.newStart ?? file.lines.length + 1) - end(file.hunks[index]).new;

const context = (file, old, now) => ({ kind: 'ctx', old, new: now, text: file.lines[now - 1] ?? '' });

const merged = hunks => {
  const kept = [];
  for (const hunk of hunks) {
    const last = kept.at(-1);
    if (last && end(last).new >= hunk.newStart) {
      kept[kept.length - 1] = { ...last, lines: [...last.lines, ...hunk.lines] };
    } else {
      kept.push(hunk);
    }
  }
  return kept;
};

// Reveals up to STEP unchanged lines above or below one hunk, joining it to a neighbour it reaches.
export const expand = (file, index, way) => {
  const hunk = file.hunks[index];
  if (!hunk) {
    return file;
  }
  const count = Math.min(STEP, way === 'up' ? hiddenAbove(file, index) : hiddenBelow(file, index));
  if (count <= 0) {
    return file;
  }
  const after = end(hunk);
  const grown =
    way === 'up'
      ? {
          oldStart: hunk.oldStart - count,
          newStart: hunk.newStart - count,
          lines: [...Array.from({ length: count }, (_, i) => context(file, hunk.oldStart - count + i, hunk.newStart - count + i)), ...hunk.lines],
        }
      : { ...hunk, lines: [...hunk.lines, ...Array.from({ length: count }, (_, i) => context(file, after.old + i, after.new + i))] };
  return { ...file, hunks: merged(file.hunks.with(index, grown)) };
};

const flagged = (review, file, line) => review.target === 'file' && review.file === file.path && review.line !== null && line.new === review.line;

// A markdown file shows rendered until its toggle asks for the diff (#1928).
const rendered = file => typeof file.markdown === 'string' && file.view !== 'diff';

const hidden = path => path.split('/').some(part => part.startsWith('.'));

const visible = (file, showHidden) => showHidden || !hidden(file.path);

// True when the card's comment sits inline in its diff instead of in the body.
export const inline = (review, files = [], { showHidden = false } = {}) =>
  files.some(file => visible(file, showHidden) && !rendered(file) && file.hunks.some(hunk => hunk.lines.some(line => flagged(review, file, line))));

const SIGNS = { add: '+', del: '-', ctx: ' ' };

const row = (review, file, line) => {
  const lit = flagged(review, file, line);
  const drawn = `<tr class="${line.kind}${lit ? ' flagged' : ''}"><td class="num">${line.old ?? ''}</td><td class="num">${line.new ?? ''}</td><td class="code"><span class="sign">${SIGNS[line.kind]}</span>${escapeHtml(line.text)}</td></tr>`;
  return lit ? `${drawn}<tr class="inline-comment"><td colspan="3"><div class="body">${review.html}</div></td></tr>` : drawn;
};

const button = (way, fileIndex, hunkIndex) =>
  `<button type="button" data-expand="${way}" data-file="${fileIndex}" data-hunk="${hunkIndex}" aria-label="show lines ${way === 'up' ? 'above' : 'below'}">${way === 'up' ? '&uarr;' : '&darr;'}</button>`;

// One row between two shown hunks, holding the lower edge of the one above and the upper edge of the one below.
const expander = (file, fileIndex, above, below) => {
  const buttons = [
    above !== undefined && hiddenBelow(file, above) > 0 ? button('down', fileIndex, above) : '',
    below !== undefined && hiddenAbove(file, below) > 0 ? button('up', fileIndex, below) : '',
  ].join('');
  return buttons ? `<tr class="expand"><td colspan="2">${buttons}</td><td class="code"></td></tr>` : '';
};

const fileRows = (review, file, fileIndex, hunkIndexes) =>
  [
    ...hunkIndexes.flatMap((hunkIndex, i) => [
      expander(file, fileIndex, hunkIndexes[i - 1], hunkIndex),
      ...file.hunks[hunkIndex].lines.map(line => row(review, file, line)),
    ]),
    expander(file, fileIndex, hunkIndexes.at(-1), undefined),
  ].join('');

const toggle = (file, fileIndex) => {
  if (typeof file.markdown !== 'string') {
    return '';
  }
  const [view, label] = rendered(file) ? ['diff', 'Diff'] : ['markdown', 'Rendered'];
  return `<button type="button" data-view="${view}" data-file="${fileIndex}">${label}</button>`;
};

const fileBody = (review, file, fileIndex, hunkIndexes) =>
  rendered(file) ? `<article class="markdown">${file.markdown}</article>` : `<table>${fileRows(review, file, fileIndex, hunkIndexes)}</table>`;

const fileView = (review, file, fileIndex, hunkIndexes) => `<details class="diff" open>
    <summary data-file="${fileIndex}"><span class="chevron" aria-hidden="true"></span><code>${escapeHtml(file.path)}</code>${toggle(file, fileIndex)}</summary>
    ${fileBody(review, file, fileIndex, hunkIndexes)}
  </details>`;

// The flagged commit's diff, GitHub style: one collapsible table per file, old and new line numbers beside each line.
// Hidden files, such as flags under .tf/review/, show only on request; each keeps its index for the expand controls.
export const diffView = (review, files = [], { showHidden = false } = {}) =>
  files
    .map((file, fileIndex) =>
      visible(file, showHidden)
        ? fileView(
            review,
            file,
            fileIndex,
            file.hunks.map((_, hunkIndex) => hunkIndex),
          )
        : '',
    )
    .join('');

// Only the hunk holding the flagged line, or nothing when the flag points at no line in the diff.
export const flaggedHunk = (review, files = [], { showHidden = false } = {}) => {
  for (const [fileIndex, file] of files.entries()) {
    if (!visible(file, showHidden)) {
      continue;
    }
    const hunkIndex = file.hunks.findIndex(hunk => hunk.lines.some(line => flagged(review, file, line)));
    if (hunkIndex !== -1) {
      return fileView(review, file, fileIndex, [hunkIndex]);
    }
  }
  return '';
};
