import { mountAnalytics } from './analytics.js';
import { mountSystem } from './system.js';

// Every tab is a panel of index.html, so switching shows one and hides the rest, and the chat keeps its turns,
// scroll, draft and connection (#2224). The URL names the tab: /mod/, / for review, /files/<path>, /trains/ (#2182) and /system/ (#2866), renamed from system and analytics in #3238.
const tabOf = pathname => {
  if (/^\/mod\/?$/.test(pathname)) {
    return 'mod';
  }
  if (/^\/files(?:\/|$)/.test(pathname)) {
    return 'files';
  }
  if (/^\/trains\/?$/.test(pathname)) {
    return 'trains';
  }
  return /^\/system\/?$/.test(pathname) ? 'system' : 'review';
};

const TITLES = { mod: 'tf mod', review: 'tf review', files: 'tf files', trains: 'tf trains', system: 'tf system' };

// The files tab's VS Code, built ahead into the server's public folder (#2215). A full URL, not a path, so Vite's dev
// server neither bundles the source nor adds the ?import that makes it refuse a public file.
const WORKBENCH = new URL('/workbench/files.js', location.href).href;

const startFiles = () => {
  document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/workbench/files.css' }));
  return import(/* @vite-ignore */ WORKBENCH);
};

// VS Code loads in the background a second after the page loads, once the open pane has shown its content (#2315), so
// the files tab is ready when clicked without slowing that pane (#2557).
const PRELOAD_AFTER_MS = 1000;
const afterLoad = start => {
  const idle = globalThis.requestIdleCallback ?? (callback => callback());
  const later = () => setTimeout(() => idle(start), PRELOAD_AFTER_MS);
  if (document.readyState === 'complete') {
    later();
  } else {
    globalThis.addEventListener('load', later, { once: true });
  }
};

// Trains and system start on their first visit; files on its first visit or once the page has loaded.
const STARTS = {
  files: startFiles,
  trains: () => mountSystem(document.querySelector('#trains')),
  system: () => mountAnalytics(document.querySelector('#system')),
};

export const mountTabs = () => {
  const tabs = document.querySelector('nav[aria-label="tabs"]');
  const started = new Set();
  // Where each tab was left, so going back to it returns there. Screen-only.
  const left = { mod: '/mod/', review: '/', files: '/files/', trains: '/trains/', system: '/system/' };
  let tab;

  const start = name => {
    if (!started.has(name)) {
      started.add(name);
      STARTS[name]?.();
    }
  };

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
    start(name);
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
  afterLoad(() => start('files'));
};
