/** tf's Node compile cache, which keeps its starts fast by not compiling Pi again on each launch (#274). */
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

const entries = (dir: string) => readdirSync(dir, { recursive: true }).length;

/**
 * Node writes the compile cache when the process exits. A tf that never exits cleanly (SIGKILL, a closed terminal, every spec's
 * teardown) would leave it empty, and the next start would compile Pi again (#274).
 */
test.skip("A running tf has already written Pi's compiled code to its compile cache", async ({ terminal }) => {
  const cache = mkdtempSync(path.join(tmpdir(), 'tf-cache-'));
  await startTf(terminal, { fixture: 'state/tests-due', env: { GH_TOKEN: 'gho_launch', XDG_CACHE_HOME: cache } });
  // Pi and the extension are about 2000 modules.
  await expect.poll(() => entries(cache), { timeout: 5000 }).toBeGreaterThan(1000);
});
