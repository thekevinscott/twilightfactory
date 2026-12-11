import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent';
import { codeDirs, codeVersion, loadedVersion } from './code-version.js';

// ESM caches a module by its URL, so a new version of tf's code loads under URLs that carry the version.
// A module of a versioned graph passes its version on to every import inside tf's code; Pi and the rest
// of node_modules load once, so the reloaded extension shares them with the session it joins (#464).
let hooked = false;
const hook = () => {
  if (hooked) {
    return;
  }
  hooked = true;
  const roots = codeDirs().map(dir => pathToFileURL(dir + path.sep).href);
  registerHooks({
    resolve: (specifier, context, nextResolve) => {
      const resolved = nextResolve(specifier, context);
      const version = context.parentURL?.startsWith('file:') ? new URL(context.parentURL).searchParams.get('v') : null;
      const inTf = roots.some(root => resolved.url.startsWith(root));
      if (version === null || version === undefined || !inTf) {
        return resolved;
      }
      const url = new URL(resolved.url);
      url.searchParams.set('v', version);
      return { ...resolved, url: url.href };
    },
  });
};

// Pi calls the factory again on every reload. It runs the code on disk then, unless that is the code tf started with.
export const reloadable = (started: ExtensionFactory): ExtensionFactory => {
  let first = true;
  return async pi => {
    const version = first ? loadedVersion : codeVersion();
    first = false;
    if (version === loadedVersion) {
      return started(pi);
    }
    hook();
    const url = pathToFileURL(fileURLToPath(new URL('./extension.js', import.meta.url)));
    url.searchParams.set('v', version);
    const fresh = (await import(url.href)) as { default: ExtensionFactory };
    return fresh.default(pi);
  };
};
