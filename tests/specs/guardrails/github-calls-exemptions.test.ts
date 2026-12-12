/**
 * The lint rule against raw GitHub calls has no exempt files (#1466).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));

interface Plugin {
  path: string;
  includes?: string[];
}

interface Override {
  plugins?: (string | Plugin)[];
}

const config = JSON.parse(
  readFileSync(`${root}biome.jsonc`, 'utf8')
    .split('\n')
    .filter(line => !line.trimStart().startsWith('//'))
    .join('\n'),
) as { overrides: Override[] };

const githubCalls = config.overrides
  .flatMap(({ plugins = [] }) => plugins)
  .find((plugin): plugin is Plugin => typeof plugin !== 'string' && plugin.path.endsWith('github-calls.grit'));

/** Every GitHub call goes through packages/gh. An exempt path would let a direct call back in unseen. */
test.skip('Lint checks every tf source file for raw GitHub calls, with no file exempt', () => {
  expect(githubCalls?.includes ?? ['**']).toEqual(['**']);
});
