import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The files tab's VS Code, built ahead and served as is: the dev server's unbundled VS Code took seconds to open (#2215).
export default defineConfig({
  root: fileURLToPath(new URL('review-site', import.meta.url)),
  base: '/workbench/',
  logLevel: 'error',
  build: {
    outDir: fileURLToPath(new URL('review-dist/workbench', import.meta.url)),
    emptyOutDir: true,
    chunkSizeWarningLimit: Number.POSITIVE_INFINITY,
    // An extension's small files inlined as data: URLs have no address a webview off a secure context can load (#2264).
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: { files: fileURLToPath(new URL('review-site/files.js', import.meta.url)) },
      output: {
        entryFileNames: '[name].js',
        // Chrome parses one 9MB file on one thread; in chunks it parses them in parallel. VS Code's modules import each
        // other in circles, so the chunks must keep source order.
        strictExecutionOrder: true,
        codeSplitting: { groups: [{ name: 'vscode', test: /node_modules/, maxSize: 1_000_000 }] },
        assetFileNames: asset => (asset.names.some(name => name.endsWith('.css')) ? '[name][extname]' : 'assets/[name]-[hash][extname]'),
      },
    },
  },
});
