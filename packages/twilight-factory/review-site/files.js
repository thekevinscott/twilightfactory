import { escapeHtml } from '/html.js';

export const pageHref = path => `/files/${path.split('/').filter(Boolean).map(encodeURIComponent).join('/')}`;

// The repo's name, then each folder down to the shown path; the last one is where you are, so it isn't a link.
export const crumbs = (repo, path) => {
  const parts = path.split('/').filter(Boolean);
  const names = [repo, ...parts];
  return names
    .map((name, index) =>
      index === names.length - 1 ? `<span>${escapeHtml(name)}</span>` : `<a href="${pageHref(parts.slice(0, index).join('/'))}">${escapeHtml(name)}</a>`,
    )
    .join('<span class="sep">/</span>');
};

const ICONS = { tree: '▸', blob: '·', commit: '↗' };

const entryRow = (path, entry) => {
  const name = escapeHtml(entry.name);
  // A submodule's files live in another repo.
  const href = pageHref([path, entry.name].join('/'));
  const label = entry.type === 'commit' ? `<span>${name}</span>` : `<a href="${href}">${name}</a>`;
  return `<li class="${entry.type}"><span class="icon" aria-hidden="true">${ICONS[entry.type]}</span>${label}</li>`;
};

export const folderView = folder => {
  const readme = folder.readme === null ? '' : `<article class="readme">${folder.readme}</article>`;
  return `<ul class="entries">${folder.entries.map(entry => entryRow(folder.path, entry)).join('')}</ul>${readme}`;
};

const sourceTable = lines =>
  `<table class="source">${lines
    .map((line, index) => {
      const id = `L${index + 1}`;
      return `<tr id="${id}"><td class="num"><a href="#${id}">${index + 1}</a></td><td class="code">${line}</td></tr>`;
    })
    .join('')}</table>`;

const size = bytes => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`);

const modeButton = (mode, name, label) => `<button type="button" data-mode="${name}" aria-pressed="${mode === name}">${label}</button>`;

const HIDDEN = 'Binary or large file not shown.';

const fileBody = (file, mode) => {
  if (file.lines === null) {
    return `<p class="empty">${HIDDEN}</p>`;
  }
  if (mode === 'preview' && file.markdown !== null) {
    return `<article class="markdown">${file.markdown}</article>`;
  }
  return sourceTable(file.lines);
};

export const fileView = (file, mode) => {
  const toggle =
    file.markdown === null || file.lines === null
      ? ''
      : `<div class="actions">${modeButton(mode, 'preview', 'Preview')}${modeButton(mode, 'source', 'Source')}</div>`;
  const about = file.lines === null ? size(file.size) : [`${file.lines.length} lines`, size(file.size)].join(' · ');
  return `<section class="file"><header><span>${about}</span>${toggle}</header>${fileBody(file, mode)}</section>`;
};

const RELATIVE = /^(?![a-z][a-z0-9+.-]*:|\/|#)/i;

// Rendered markdown links relative to its own folder, which isn't the page's URL.
export const relink = (root, folder) => {
  for (const link of root.querySelectorAll('.readme a[href], .markdown a[href]')) {
    const href = link.getAttribute('href');
    if (!RELATIVE.test(href)) {
      continue;
    }
    const url = new URL(href, `http://tf${pageHref(folder).replace(/\/?$/, '/')}`);
    link.setAttribute('href', `${url.pathname}${url.hash}`);
  }
};
