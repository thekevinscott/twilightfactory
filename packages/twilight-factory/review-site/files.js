import { getService, IEditorService, ITextModelService, IWebviewService, initialize } from '@codingame/monaco-vscode-api';
import { Emitter, Event } from '@codingame/monaco-vscode-api/vscode/vs/base/common/event';
import { StringSHA1 } from '@codingame/monaco-vscode-api/vscode/vs/base/common/hash';
import { Disposable } from '@codingame/monaco-vscode-api/vscode/vs/base/common/lifecycle';
import { FileAccess } from '@codingame/monaco-vscode-api/vscode/vs/base/common/network';
import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri';
import { decodeAuthority } from '@codingame/monaco-vscode-api/vscode/vs/workbench/contrib/webview/common/webview';
import EditorWorker from '@codingame/monaco-vscode-api/workers/editor.worker?worker';
import extensionHostWorker from '@codingame/monaco-vscode-api/workers/extensionHost.worker?worker&url';
import getConfiguration, { initUserConfiguration } from '@codingame/monaco-vscode-configuration-service-override';
import getExplorer from '@codingame/monaco-vscode-explorer-service-override';
import getExtensions from '@codingame/monaco-vscode-extensions-service-override';
import {
  FileChangeType,
  FilePermission,
  FileSystemProviderCapabilities,
  FileSystemProviderError,
  FileSystemProviderErrorCode,
  FileType,
  registerFileSystemOverlay,
} from '@codingame/monaco-vscode-files-service-override';
import getLanguages from '@codingame/monaco-vscode-languages-service-override';
import getModel from '@codingame/monaco-vscode-model-service-override';
import getTextmate from '@codingame/monaco-vscode-textmate-service-override';
import TextmateWorker from '@codingame/monaco-vscode-textmate-service-override/worker?worker';
import getTheme from '@codingame/monaco-vscode-theme-service-override';
import getWorkbench from '@codingame/monaco-vscode-workbench-service-override';
import '@codingame/monaco-vscode-theme-defaults-default-extension';
import '@codingame/monaco-vscode-markdown-basics-default-extension';
import '@codingame/monaco-vscode-markdown-language-features-default-extension';
import '@codingame/monaco-vscode-typescript-basics-default-extension';
import '@codingame/monaco-vscode-javascript-default-extension';
import '@codingame/monaco-vscode-json-default-extension';
import '@codingame/monaco-vscode-yaml-default-extension';
import '@codingame/monaco-vscode-shellscript-default-extension';
import '@codingame/monaco-vscode-css-default-extension';
import '@codingame/monaco-vscode-html-default-extension';
import '@codingame/monaco-vscode-python-default-extension';

// VS Code for the web, with main's head as its read-only workspace (#1965).

const EXTENSION_HOST = 'extensionHostWorkerMain';
globalThis.MonacoEnvironment = {
  getWorker: (_id, label) => {
    if (label === 'TextMateWorker') {
      return new TextmateWorker();
    }
    return label === EXTENSION_HOST ? undefined : new EditorWorker();
  },
  getWorkerUrl: (_id, label) => (label === EXTENSION_HOST ? extensionHostWorker : undefined),
  getWorkerOptions: (_id, label) => (label === EXTENSION_HOST ? { type: 'module' } : undefined),
};

// Plain http on any host but localhost is no secure context, so the browser hides crypto.subtle and service workers,
// and VS Code starts neither its extension host nor a webview: markdown showed blank (#2264). VS Code hashes only to
// name an origin, which SHA-1 does as well as SHA-256.
const insecure = !globalThis.isSecureContext;
if (insecure && !globalThis.crypto.subtle) {
  const digest = async (_algorithm, data) => {
    const sha = new StringSHA1();
    sha.update(new TextDecoder().decode(data));
    return Uint8Array.from(sha.digest().match(/../g), byte => Number.parseInt(byte, 16)).buffer;
  };
  Object.defineProperty(globalThis.crypto, 'subtle', { value: { digest } });
}

// With no service worker to answer a webview's resource URLs, it loads the extension's files, such as the markdown
// preview's script, from where this server serves them.
const WEBVIEW_RESOURCE = /https:\/\/(?<scheme>[a-z][\w.-]*)(?:\+|%2B)(?<authority>[\w-]*)\.vscode-resource\.vscode-cdn\.net(?<path>\/[^"'\s?#]*)/g;
const servedUrl = (url, ...rest) => {
  const { scheme, authority, path } = rest.at(-1);
  const served = FileAccess.uriToBrowserUri(URI.from({ scheme, authority: decodeAuthority(authority), path: URI.parse(`x:${path}`).path }));
  return served.scheme === 'http' || served.scheme === 'https' ? served.toString(true) : url;
};

const HIDDEN = 'Binary or large file not shown.';
const EMPTY_TREE_MS = 3000;
const encode = path => path.split('/').filter(Boolean).map(encodeURIComponent).join('/');

// VS Code reloads a file only when its mtime or size changes, so the mtime stands for the text.
const version = (text = '') => {
  let hash = 0;
  for (const char of text) {
    hash = (hash * 31 + char.codePointAt(0)) % 2 ** 32;
  }
  return hash;
};

// VS Code keeps a file's text after its tab closes, until it hears the file changed, so a file whose text moved with
// main is announced as changed (#2267).
const changes = new Emitter();
const versions = new Map();
const announce = (path, entry) => {
  if (entry?.kind !== 'blob') {
    return;
  }
  const now = version(entry.text ?? undefined);
  const before = versions.get(path);
  versions.set(path, now);
  if (before !== undefined && before !== now) {
    changes.fire(path);
  }
};

// Main moves under the tab, so answers are shared only while in flight: Refresh asks again (#2267).
const pending = new Map();
const read = path => {
  if (!pending.has(path)) {
    const entry = fetch(`/api/files/${encode(path)}`)
      .then(async answer => {
        if (answer.status === 404) {
          return null;
        }
        const body = await answer.json();
        if (!answer.ok) {
          throw new Error(body.error ?? `the file browser answered ${answer.status}`);
        }
        announce(path, body);
        return body;
      })
      .finally(() => pending.delete(path));
    pending.set(path, entry);
  }
  return pending.get(path);
};

const onTab = () => location.pathname.startsWith('/files');

const start = async container => {
  const { repo } = await read('');
  const root = `/${repo}`;
  const repoPath = uri => uri.path.slice(root.length + 1);
  const inRepo = uri => uri.path === root || uri.path.startsWith(`${root}/`);
  const found = async uri => {
    const entry = inRepo(uri) ? await read(repoPath(uri)) : null;
    if (!entry) {
      throw FileSystemProviderError.create(uri.toString(), FileSystemProviderErrorCode.FileNotFound);
    }
    return entry;
  };
  const refuse = () => Promise.reject(FileSystemProviderError.create("main can't change here", FileSystemProviderErrorCode.NoPermissions));

  registerFileSystemOverlay(1, {
    // biome-ignore lint/suspicious/noBitwiseOperators: VS Code's capabilities are bit flags.
    capabilities: FileSystemProviderCapabilities.FileReadWrite | FileSystemProviderCapabilities.PathCaseSensitive | FileSystemProviderCapabilities.Readonly,
    onDidChangeCapabilities: Event.None,
    onDidChangeFile: listener => changes.event(path => listener([{ type: FileChangeType.UPDATED, resource: URI.file(`${root}/${path}`) }])),
    watch: () => Disposable.None,
    stat: async uri => {
      const entry = await found(uri);
      const type = entry.kind === 'tree' ? FileType.Directory : FileType.File;
      return { type, size: entry.size ?? 0, ctime: 0, mtime: version(entry.text ?? undefined), permissions: FilePermission.Readonly };
    },
    // A folder read again, as on Refresh, reads again the files in it that VS Code has seen.
    readdir: async uri => {
      const entry = await found(uri);
      for (const child of entry.entries) {
        const path = [repoPath(uri), child.name].filter(Boolean).join('/');
        if (versions.has(path)) {
          read(path).catch(() => undefined);
        }
      }
      // A submodule's files live in another repo.
      return entry.entries.filter(child => child.type !== 'commit').map(child => [child.name, child.type === 'tree' ? FileType.Directory : FileType.File]);
    },
    readFile: async uri => new TextEncoder().encode((await found(uri)).text ?? HIDDEN),
    writeFile: refuse,
    mkdir: refuse,
    delete: refuse,
    rename: refuse,
  });

  await initUserConfiguration(
    JSON.stringify({
      'workbench.colorTheme': 'Default Dark Modern',
      'workbench.startupEditor': 'none',
      'workbench.editorAssociations': { '*.md': 'vscode.markdown.preview.editor', '*.markdown': 'vscode.markdown.preview.editor' },
      'security.workspace.trust.enabled': false,
    }),
  );
  // VS Code draws under the folder tree tabs.js shows while it starts, and takes that down once its explorer shows.
  const host = Object.assign(document.createElement('div'), { className: 'files-host' });
  container.querySelector(':scope > .empty')?.remove();
  container.append(host);
  const drawn = new MutationObserver(() => {
    if (host.querySelector('.explorer-folders-view [role="treeitem"]')) {
      firstTreeDone();
    }
  });
  const firstTreeDone = () => {
    drawn.disconnect();
    container.querySelector(':scope > .files-first')?.remove();
  };
  drawn.observe(host, { childList: true, subtree: true });
  await initialize(
    {
      ...getConfiguration(),
      ...getWorkbench(),
      ...getExplorer(),
      ...getTextmate(),
      ...getTheme(),
      ...getLanguages(),
      ...getModel(),
      ...getExtensions({ enableWorkerExtensionHost: true }),
    },
    host,
    { workspaceProvider: { trusted: true, open: async () => false, workspace: { folderUri: URI.file(root) } } },
  );

  if (insecure) {
    const webviews = await getService(IWebviewService);
    const create = webviews.createWebviewElement.bind(webviews);
    // The service is a lazy proxy that caches each method it hands out, so a plain assignment never reaches callers.
    Object.defineProperty(webviews, 'createWebviewElement', {
      value: info => {
        const webview = create({ ...info, options: { ...info.options, disableServiceWorker: true } });
        const setHtml = webview.setHtml.bind(webview);
        webview.setHtml = html => setHtml(html.replace(WEBVIEW_RESOURCE, servedUrl));
        return webview;
      },
    });
  }

  const editors = await getService(IEditorService);
  const textModels = await getService(ITextModelService);
  // The markdown preview caches a render by the text's version, which starts over when a closed file reopens, so main's
  // new text showed the old render. Each opened file's text stays alive instead, and reloads when main moves it (#2267).
  const held = new Set();
  let following = Disposable.None;
  // The URL names the open file, and its selected lines as GitHub does: #L3 or #L3-L5.
  editors.onDidActiveEditorChange(() => {
    const uri = editors.activeEditor?.resource;
    // The files tab owns the URL only while it is open.
    if (!(uri && inRepo(uri) && onTab())) {
      return;
    }
    if (!held.has(uri.path)) {
      held.add(uri.path);
      textModels.createModelReference(uri).catch(() => held.delete(uri.path));
    }
    const address = `/files/${encode(repoPath(uri))}`;
    if (address !== location.pathname) {
      history.replaceState(null, '', address);
    }
    following.dispose();
    following =
      editors.activeTextEditorControl?.onDidChangeCursorSelection?.(({ selection, source }) => {
        if (source === 'api' || !onTab()) {
          return;
        }
        const { startLineNumber: first, endLineNumber, endColumn } = selection;
        // A click on a line number selects up to the next line's start.
        const last = endColumn === 1 && endLineNumber > first ? endLineNumber - 1 : endLineNumber;
        const hash = first === last ? `#L${first}` : `#L${first}-L${last}`;
        history.replaceState(null, '', `${location.pathname}${hash}`);
      }) ?? Disposable.None;
  });

  // The file the URL names, with the lines its hash names selected.
  const openFromUrl = async () => {
    if (!onTab()) {
      return;
    }
    const opened = location.pathname
      .replace(/^\/files\/?/, '')
      .split('/')
      .filter(Boolean)
      .map(decodeURIComponent)
      .join('/');
    if (opened === '' || (await read(opened))?.kind !== 'blob') {
      return;
    }
    const lines = /^#L(?<first>\d+)(?:-L(?<last>\d+))?$/.exec(location.hash)?.groups;
    // A link to a line opens a markdown file on its source, where the lines are.
    const reveal = lines && {
      override: 'default',
      selection: { startLineNumber: Number(lines.first), startColumn: 1, endLineNumber: Number(lines.last ?? lines.first), endColumn: Number.MAX_SAFE_INTEGER },
    };
    await editors.openEditor({ resource: URI.file(`${root}/${opened}`), options: { pinned: true, ...reveal } });
  };
  globalThis.addEventListener('hashchange', openFromUrl);
  // A folder with nothing in it never draws a row.
  setTimeout(firstTreeDone, EMPTY_TREE_MS);
  await openFromUrl();
};

const main = document.querySelector('#workbench');
start(main).catch(error => {
  main.replaceChildren(Object.assign(document.createElement('p'), { className: 'empty', textContent: error.message }));
});
