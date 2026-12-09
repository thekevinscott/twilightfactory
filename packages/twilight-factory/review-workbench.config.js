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
    rolldownOptions: {
      input: { files: fileURLToPath(new URL('review-site/files.js', import.meta.url)) },
      output: {
        entryFileNames: '[name].js',
        assetFileNames: asset => (asset.names.some(name => name.endsWith('.css')) ? '[name][extname]' : 'assets/[name]-[hash][extname]'),
      },
    },
  },
});
