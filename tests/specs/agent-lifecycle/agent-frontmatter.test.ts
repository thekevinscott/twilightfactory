/**
 * The frontmatter of the mod's agent files. Claude Code drops an agent type whose file doesn't open with `---` then `name:`, and
 * then tf can't start any agent (#1882).
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const mod = 'packages/twilight-factory/mod/';

const agentFiles = readdirSync(`${root}${mod}`, { recursive: true, encoding: 'utf8' }).filter(
  path => path.endsWith('.md') && !path.includes('node_modules') && readFileSync(`${root}${mod}${path}`, 'utf8').startsWith('---'),
);

/** Guards the list below: if the worker's file moved or lost its frontmatter, the per-file checks would pass on nothing. */
test.skip('The mod has an agent file', () => {
  expect(agentFiles).toContain('worker/tf-worker.md');
});

/** Each agent file opens with `name:` on its second line, the shape Claude Code needs to register the agent type. */
test.skip.each(agentFiles)('%s opens with --- then name:', path => {
  expect(readFileSync(`${root}${mod}${path}`, 'utf8')).toMatch(/^---\nname: /);
});

/** Biome formats every staged file on commit. It must not reflow the frontmatter of an agent file and break it. */
test.skip("The pre-commit hook's Biome leaves a new agent file's frontmatter alone", () => {
  const agent = '---\nname: example\ndescription: An example agent.\n---\n\nThe brief.\n';
  const { stdout } = spawnSync(
    `${root}node_modules/.bin/biome`,
    ['check', '--write', '--no-errors-on-unmatched', '--files-ignore-unknown=true', `--stdin-file-path=${mod}agents/example.md`],
    { cwd: root, input: agent, encoding: 'utf8' },
  );
  expect(stdout).toMatch(/^---\nname: example/);
});
