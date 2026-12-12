/**
 * The issues tf keeps a copy of in the checkout's `.twilightfactory/issues/` can be searched by similarity with
 * dirsql's embeddings plugin, through the query in tf's one dirsql config (#2660). tf's loop never loads the plugin:
 * it runs a local model, so the query is for `uvx --with dirsql-plugin-embeddings dirsql`. The container has no
 * network for the model, so the spec stands in for the plugin with sqlite-vec and a worker that embeds by words, and
 * runs the query with dirsql's own CLI.
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const DIRSQL = fileURLToPath(new URL('../../../packages/twilight-factory/node_modules/.bin/dirsql', import.meta.url));

// The plugin's `embed()` and sqlite-vec, as its own config fragment declares them. Each word lands in one of the 512
// components the plugin's model has.
const pluginStandIn = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-embed-'));
  writeFileSync(
    path.join(dir, 'worker.mjs'),
    `import { createInterface } from 'node:readline';
const embed = text => {
  const vector = Array(512).fill(0);
  for (const word of String(text).toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    let hash = 0;
    for (const char of word) { hash = (hash * 31 + char.charCodeAt(0)) % 512; }
    vector[hash] += 1;
  }
  return vector;
};
for await (const line of createInterface({ input: process.stdin })) {
  console.log(JSON.stringify({ ok: embed(JSON.parse(line).call[0]) }));
}
`,
  );
  const vec = createRequire(import.meta.url)('sqlite-vec').getLoadablePath();
  const config = path.join(dir, 'plugin.dirsql.toml');
  writeFileSync(
    config,
    `[[dirsql.extension]]
path = ${JSON.stringify(vec)}
entrypoint = "sqlite3_vec_init"

[[dirsql.function]]
name = "embed"
args = [1, 2]
command = ${JSON.stringify(`${process.execPath} worker.mjs`)}
deterministic = true
`,
  );
  return config;
};

// The query in tf's .dirsql.toml, above its issues table.
const NEAREST = (question: string, k: number) => `
  SELECT content ->> 'number' AS number, content ->> 'title' AS title,
    vec_distance_cosine(embed(content ->> 'title' || char(10, 10) || coalesce(content ->> 'body', '')), embed('${question}')) AS distance
  FROM './.twilightfactory/issues/*.json' WHERE content ->> 'title' IS NOT NULL ORDER BY distance LIMIT ${k}`;

// Rows of `sql`, or none while the issues are not there yet.
const query = async (cwd: string, plugin: string, sql: string): Promise<Record<string, unknown>[]> => {
  try {
    const { stdout } = await promisify(execFile)(DIRSQL, [sql, '-c', plugin], { cwd, encoding: 'utf8' });
    return JSON.parse(stdout);
  } catch {
    return [];
  }
};

/**
 * Each issue the loop hears of is embedded by its title and body, and a question finds the issue nearest it. The
 * fixture's #5 is "An epic".
 */
test.skip('the issues tf keeps can be searched by similarity', async () => {
  const cwd = gitRepo();
  const plugin = pluginStandIn();
  startLoop(cwd, { ...process.env, ...proxyEnv('pane-issues/list'), GH_TOKEN: 'gho_issues_embeddings' });
  await expect
    .poll(() => query(cwd, plugin, NEAREST('an epic', 1)).then(rows => rows.map(({ number, title }) => ({ number, title }))), {
      timeout: 20_000,
      interval: 500,
    })
    .toEqual([{ number: 5, title: 'An epic' }]);
}, 40_000);
