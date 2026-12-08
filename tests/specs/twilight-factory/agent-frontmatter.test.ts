import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// #1882: Claude Code drops an agent type whose file doesn't open with `---` then `name:`, and tf can't start any agent.

const root = fileURLToPath(new URL('../../../', import.meta.url));
const mod = 'packages/twilight-factory/mod/';

const agentFiles = readdirSync(`${root}${mod}`, { recursive: true, encoding: 'utf8' }).filter(
  path => path.endsWith('.md') && !path.includes('node_modules') && readFileSync(`${root}${mod}${path}`, 'utf8').startsWith('---'),
);

test('The mod has an agent file', () => {
  expect(agentFiles).toContain('worker/tf-worker.md');
});

test.each(agentFiles)('%s opens with --- then name:', path => {
  expect(readFileSync(`${root}${mod}${path}`, 'utf8')).toMatch(/^---\nname: /);
});

test("The pre-commit hook's Biome leaves a new agent file's frontmatter alone", () => {
  const agent = '---\nname: example\ndescription: An example agent.\n---\n\nThe brief.\n';
  const { stdout } = spawnSync(
    `${root}node_modules/.bin/biome`,
    ['check', '--write', '--no-errors-on-unmatched', '--files-ignore-unknown=true', `--stdin-file-path=${mod}agents/example.md`],
    { cwd: root, input: agent, encoding: 'utf8' },
  );
  expect(stdout).toMatch(/^---\nname: example/);
});
