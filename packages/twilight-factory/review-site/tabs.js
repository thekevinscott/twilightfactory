// A tab swaps the page area in place, so the chat keeps its turns, scroll, draft and connection (#2224). Each tab's
// HTML page still serves its URL, for a reload, and its pane holds the script that runs it. A tab once shown keeps
// its nodes and state for the next visit.
const TABS = [
  { name: 'files', title: 'tf files', page: '/files.html', path: /^\/files(?:\/|$)/ },
  { name: 'system', title: 'tf system', page: '/system.html', path: /^\/system\/?$/ },
  { name: 'review', title: 'tf review', page: '/', path: /^/ },
];

const SHEETS = 'link[rel=stylesheet]';

const tabAt = pathname => TABS.find(tab => tab.path.test(pathname));

export const mountTabs = () => {
  const pane = document.querySelector('.pane');
  const links = pane.querySelectorAll('.pages a');
  const content = new Map();
  const where = new Map();
  let current = tabAt(location.pathname);
  let attached = current.name;
  content.set(current.name, Promise.resolve([...pane.children].filter(node => !node.matches('.masthead'))));

  const mark = () => {
    for (const link of links) {
      if (tabAt(new URL(link.href).pathname) === current) {
        link.setAttribute('aria-current', 'page');
      } else {
        link.removeAttribute('aria-current');
      }
    }
    document.title = current.title;
  };

  const fetchContent = async tab => {
    const html = await (await fetch(tab.page)).text();
    const page = new DOMParser().parseFromString(html, 'text/html');
    const base = new URL(tab.page, location.href);
    const loaded = new Set(Array.from(document.querySelectorAll(SHEETS), sheet => sheet.href));
    for (const sheet of page.querySelectorAll(SHEETS)) {
      const { href } = new URL(sheet.getAttribute('href'), base);
      if (!loaded.has(href)) {
        document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href }));
      }
    }
    // A parsed script never runs; a new one does, once.
    return [...page.querySelector('.pane').children]
      .filter(node => !node.matches('.masthead'))
      .map(node =>
        node.matches('script')
          ? Object.assign(document.createElement('script'), { type: node.type, src: new URL(node.getAttribute('src'), base).href })
          : document.adoptNode(node),
      );
  };

  const show = async tab => {
    if (tab === current) {
      return;
    }
    current = tab;
    mark();
    if (!content.has(tab.name)) {
      content.set(tab.name, fetchContent(tab));
    }
    const nodes = await content.get(tab.name).catch(() => undefined);
    if (nodes === undefined) {
      location.reload();
      return;
    }
    if (current !== tab) {
      return;
    }
    const leaving = await content.get(attached);
    for (const node of leaving) {
      node.remove();
    }
    pane.append(...nodes);
    attached = tab.name;
    // VS Code lays itself out again on a resize, after its nodes were out of the page.
    globalThis.dispatchEvent(new Event('resize'));
  };

  pane.querySelector('.pages').addEventListener('click', event => {
    const link = event.target.closest('a');
    if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    const tab = tabAt(new URL(link.href).pathname);
    if (tab === current) {
      return;
    }
    where.set(current.name, `${location.pathname}${location.hash}`);
    history.pushState(null, '', where.get(tab.name) ?? link.href);
    show(tab);
  });
  globalThis.addEventListener('popstate', () => show(tabAt(location.pathname)));

  mark();
};
