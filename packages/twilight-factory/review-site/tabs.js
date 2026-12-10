import { mountSystem } from './system.js';

// Every tab is a panel of index.html, so switching shows one and hides the rest, and the chat keeps its turns,
// scroll, draft and connection (#2224). The URL names the tab: /mod/, / for review, /files/<path> and /system/ (#2182).
const tabOf = pathname => {
  if (/^\/mod\/?$/.test(pathname)) {
    return 'mod';
  }
  if (/^\/files(?:\/|$)/.test(pathname)) {
    return 'files';
  }
  return /^\/system\/?$/.test(pathname) ? 'system' : 'review';
};

const TITLES = { mod: 'tf mod', review: 'tf review', files: 'tf files', system: 'tf system' };

// The files tab's VS Code, built ahead into the server's public folder (#2215). A full URL, not a path, so Vite's dev
// server neither bundles the source nor adds the ?import that makes it refuse a public file.
const WORKBENCH = new URL('/workbench/files.js', location.href).href;

const startFiles = () => {
  for (const [rel, href, extra] of [
    ['preload', '/api/files/', { as: 'fetch', crossOrigin: '' }],
    ['stylesheet', '/workbench/files.css', {}],
  ]) {
    document.head.append(Object.assign(document.createElement('link'), { rel, href, ...extra }));
  }
  return import(/* @vite-ignore */ WORKBENCH);
};

// Files and system start on their first visit, so the review tab doesn't load VS Code.
const STARTS = {
  files: startFiles,
  system: () => mountSystem(document.querySelector('#system')),
};

export const mountTabs = () => {
  const tabs = document.querySelector('nav[aria-label="tabs"]');
  const started = new Set();
  // Where each tab was left, so going back to it returns there. Screen-only.
  const left = { mod: '/mod/', review: '/', files: '/files/', system: '/system/' };
  let tab;

  const open = name => {
    tab = name;
    // The tab's layout keys off the body, not :has(), which restyles the page on every chat turn.
    document.body.dataset.tab = name;
    document.title = TITLES[name];
    for (const panel of document.querySelectorAll('.tab')) {
      panel.hidden = panel.dataset.tab !== name;
    }
    for (const link of tabs.querySelectorAll('a')) {
      if (link.dataset.tab === name) {
        link.setAttribute('aria-current', 'page');
      } else {
        link.removeAttribute('aria-current');
      }
    }
    if (!started.has(name)) {
      started.add(name);
      STARTS[name]?.();
    }
    globalThis.dispatchEvent(new CustomEvent('tf:tab', { detail: name }));
    // VS Code lays out on resize, and its container had no size while hidden.
    if (name === 'files') {
      globalThis.dispatchEvent(new Event('resize'));
    }
  };

  tabs.addEventListener('click', event => {
    const link = event.target.closest('a[data-tab]');
    if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    if (link.dataset.tab === tab) {
      return;
    }
    left[tab] = location.pathname + location.hash;
    history.pushState(null, '', left[link.dataset.tab]);
    open(link.dataset.tab);
  });
  globalThis.addEventListener('popstate', () => {
    if (tabOf(location.pathname) !== tab) {
      open(tabOf(location.pathname));
    }
  });
  open(tabOf(location.pathname));
};
