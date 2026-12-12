import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../packages/twilight-factory/dist/cli.js', import.meta.url));

// Review servers share one Vite cache of prebuilt libraries. Two that start on a cold cache at once each build it and
// swap their folder in, which can pull it out from under the other's page for a moment and leave a spec's page without its
// scripts (#3644). One server started before any spec builds it, so every spec's server finds it warm.
export const setup = async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'tf-warm-review-'));
  execFileSync('git', ['init', '-q'], { cwd });
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const child = spawn('node', [CLI, 'review-server'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise<void>(resolve => {
    child.stdout.on('data', chunk => {
      if (String(chunk).includes('\n')) {
        resolve();
      }
    });
    child.on('exit', () => resolve());
  });
  child.kill('SIGKILL');
  rmSync(cwd, { recursive: true, force: true });
};
