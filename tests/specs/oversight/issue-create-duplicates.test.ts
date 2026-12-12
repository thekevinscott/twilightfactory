/**
 * `tf issue create` checks for a duplicate before it files (#2661). It searches tf's copies of the issues by similarity
 * with dirsql's embeddings plugin, run through `uvx`, and asks a haiku agent whether the closest ones already cover the
 * new issue. When haiku says no, it files; when it says yes, it files nothing, prints the similar issues and asks the
 * caller to confirm with `--confirm`. The container has no network for the plugin's model or for Claude, so `uvx` here
 * runs dirsql's own CLI with sqlite-vec and a worker that embeds by words, and `claude` is a stub that answers yes or no.
 */
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, test } from 'vitest';

const DIRSQL = fileURLToPath(new URL('../../../packages/twilight-factory/node_modules/.bin/dirsql', import.meta.url));

// The plugin's `embed()` and sqlite-vec, as its own config fragment declares them. Each word lands in one of the 512
// components the plugin's model has.
const pluginStandIn = (dir: string) => {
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

// `uvx ... dirsql <args>` runs dirsql with the stand-in plugin; `claude` logs its arguments and gives `answer`.
const stubs = (answer: 'yes' | 'no') => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-dup-bin-'));
  const plugin = pluginStandIn(dir);
  const claudeLog = path.join(dir, 'claude.log');
  const write = (name: string, script: string) => {
    writeFileSync(path.join(dir, name), script);
    chmodSync(path.join(dir, name), 0o755);
  };
  write('uvx', `#!/bin/sh\nwhile [ "$1" != dirsql ]; do shift; done\nshift\nexec ${JSON.stringify(DIRSQL)} "$@" -c ${JSON.stringify(plugin)}\n`);
  write('claude', `#!/bin/sh\nprintf '%s\\n' "$@" >> ${JSON.stringify(claudeLog)}\necho ${answer}\n`);
  return { bin: dir, plugin, claudeLog };
};

const copiedNumbers = (cwd: string, plugin: string): Promise<number[]> =>
  promisify(execFile)(DIRSQL, [`SELECT content ->> 'number' AS number FROM './.twilightfactory/issues/*.json'`, '-c', plugin], {
    cwd,
    encoding: 'utf8',
  })
    .then(({ stdout }) => JSON.parse(stdout).map(({ number }: { number: number }) => number))
    .catch(() => []);

// Issue #5 of the loop's fixture is "An epic", with no body.
// biome-ignore lint/suspicious/noMisplacedAssertion: called only from inside tests.
const copied = (cwd: string, plugin: string) => expect.poll(() => copiedNumbers(cwd, plugin), { timeout: 30_000, interval: 200 }).toContain(5);

// A repo whose loop has copied pane-issues/list's issues, and `tf issue create` there against a GitHub that files #120.
const setup = async (answer: 'yes' | 'no') => {
  const cwd = gitRepo();
  const { bin, plugin, claudeLog } = stubs(answer);
  const shared = startLoop(cwd, { ...process.env, ...proxyEnv('pane-issues/list'), GH_TOKEN: 'gho_issue_duplicates' });
  await copied(cwd, plugin);
  const github = mkdtempSync(path.join(tmpdir(), 'tf-dup-gh-'));
  const repo = path.join(github, 'api.github.com/repos/thekevinscott/twilightfactory');
  mkdirSync(repo, { recursive: true });
  writeFileSync(
    path.join(repo, 'issues.json'),
    JSON.stringify({ number: 120, id: 5120, html_url: 'https://github.com/thekevinscott/twilightfactory/issues/120' }),
  );
  const { log } = await proxyRequests();
  const env = { ...shared, ...proxyEnv(github, log), GH_TOKEN: 'gho_issue_duplicates', PATH: `${bin}:${process.env.PATH}` };
  const create = (...args: string[]) =>
    promisify(execFile)(cli[0], [...cli.slice(1), 'issue', 'create', '--title', 'An epic', '--body', 'Track the epic.', '--json', ...args], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 40_000,
    }).then(
      ({ stdout }) => ({ code: 0, stdout }),
      (error: { code: number; stdout: string }) => ({ code: error.code, stdout: error.stdout }),
    );
  const posts = () => requestLog(log).filter(({ method }) => method === 'POST');
  const asked = () => (existsSync(claudeLog) ? readFileSync(claudeLog, 'utf8') : '');
  return { create, posts, asked };
};

/** Similar issues go to a haiku agent, and its answer decides whether tf files at once or asks first. */
describe.skip('tf issue create checks for a duplicate', () => {
  /**
   * Haiku says the issue exists: nothing is filed, and tf prints the similar issue and exits 1. Run again with
   * `--confirm`, it files.
   */
  test('a duplicate is shown and filed only on confirm', async () => {
    const { create, posts, asked } = await setup('yes');
    const first = await create();
    expect(first.code).toBe(1);
    expect(JSON.parse(first.stdout)).toEqual({ similar: [expect.objectContaining({ number: 5, title: 'An epic' })] });
    expect(asked()).toContain('haiku');
    expect(posts()).toEqual([]);
    const confirmed = await create('--confirm');
    expect(confirmed.code).toBe(0);
    expect(JSON.parse(confirmed.stdout)).toEqual({ number: 120, url: 'https://github.com/thekevinscott/twilightfactory/issues/120' });
    expect(posts()).toHaveLength(1);
  }, 120_000);

  /** Haiku says the similar issues are something else: tf files the issue without asking. */
  test('files when haiku says it is new', async () => {
    const { create, posts, asked } = await setup('no');
    const filed = await create();
    expect(filed.code).toBe(0);
    expect(JSON.parse(filed.stdout)).toEqual({ number: 120, url: 'https://github.com/thekevinscott/twilightfactory/issues/120' });
    expect(asked()).toContain('haiku');
    expect(posts()).toHaveLength(1);
  }, 120_000);
});
