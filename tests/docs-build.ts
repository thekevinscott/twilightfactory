import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const docs = fileURLToPath(new URL('../packages/docs/', import.meta.url));

// VitePress puts its SSR bundle in <root>/.vitepress/.temp, which can't be moved, and deletes it after each build.
// Parallel builds sharing one root deleted each other's ("Cannot find package 'vue'", #2934), so each gets its own.
export const buildDocs = (outDir: string, env: Record<string, string> = {}): void => {
  const builds = path.join(docs, '.builds');
  mkdirSync(builds, { recursive: true });
  const root = mkdtempSync(path.join(builds, 'build-'));
  try {
    mkdirSync(path.join(root, '.vitepress'));
    writeFileSync(
      path.join(root, '.vitepress', 'config.ts'),
      `import config from ${JSON.stringify(path.join(docs, '.vitepress', 'config.ts'))};\nexport default { ...config, srcDir: ${JSON.stringify(docs)} };\n`,
    );
    execFileSync(path.join(docs, 'node_modules/.bin/vitepress'), ['build', root, '--outDir', outDir], {
      cwd: docs,
      stdio: 'pipe',
      env: { ...process.env, ...env },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};
