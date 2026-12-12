/** tf re-reads GitHub with conditional requests, so an unchanged answer comes back 304 and costs no rate limit (#415). */
import { cpSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { test } from 'curtaincall/vitest';

// Every GitHub answer carries an ETag, so the proxy answers a matching If-None-Match with 304, as GitHub does.
const withETags = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-etags-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/state/waiting', import.meta.url)), dir, { recursive: true });
  // The pane reads open issues too; with no fixture each read fails, and a failed read has no ETag to send again.
  writeFileSync(path.join(dir, 'api.github.com/repos/thekevinscott/twilightfactory/issues.json'), '[]');
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.json'));
  for (const [index, file] of files.entries()) {
    writeFileSync(path.join(dir, file.replace(/\.json$/, '.headers.json')), JSON.stringify({ etag: `"fixture-${index}"` }));
  }
  return dir;
};

/**
 * Every fixture answer carries an ETag, and the proxy answers a matching If-None-Match with 304, as GitHub does. Over many rounds
 * of fast polling, every repeat read sends its ETag.
 */
test.skip('It reads GitHub again with conditional requests, which cost no rate limit when nothing changed', async ({ terminal }) => {
  const requests = await proxyRequests();
  const { term } = await startTf(terminal, {
    fixture: withETags(),
    log: requests.log,
    env: { GH_TOKEN: 'gho_etags', TF_REFRESH_MS: '200', TF_POLL_MS: '200' },
  });
  await waitForStatus(term, /tests running/);
  const githubReads = () => requestLog(requests.log).filter(({ method, url }) => method === 'GET' && url.startsWith('https://api.github.com/'));
  // Three reads a URL on average, so every URL polled on the 200ms clock has come back more than once.
  await expect.poll(() => githubReads().length / new Set(githubReads().map(({ url }) => url)).size, { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
  const reads = githubReads();
  const seen = new Set<string>();
  const unconditional = reads.filter(({ url, ifNoneMatch }) => {
    const repeat = seen.has(url);
    seen.add(url);
    return repeat && ifNoneMatch === undefined;
  });
  expect(reads.length).toBeGreaterThan(seen.size);
  expect(unconditional.map(({ url }) => url)).toEqual([]);
}, 60_000);
