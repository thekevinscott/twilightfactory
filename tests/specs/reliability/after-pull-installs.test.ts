/** tf's `after_pull` command and the `just install` recipe, which run after tf pulls `main` and before it rebuilds itself (#812). */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const root = new URL('../../../', import.meta.url);
const read = (file: string) => readFileSync(new URL(file, root), 'utf8');

const afterPull = () => /^after_pull = "(?<command>.*)"$/m.exec(read('.twilightfactory.toml'))?.groups?.command ?? '';

const installRecipe = () => /^install:\n(?<recipe>(?:[ \t]+.*\n)+)/m.exec(read('justfile'))?.groups?.recipe ?? '';

const packages = (dir = 'packages'): string[] =>
  readdirSync(new URL(`${dir}/`, root), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name !== 'node_modules')
    .flatMap(entry => {
      const sub = `${dir}/${entry.name}`;
      return readdirSync(new URL(`${sub}/`, root)).includes('package.json') ? [sub] : packages(sub);
    });

/** A pull that adds a package must install it before the build, or tf's build fails and tf crashes on its next start (#812). */
test.skip('after_pull installs dependencies before it builds', () => {
  const command = afterPull();
  expect(command).toMatch(/\bjust install\b/);
  expect(command.indexOf('just install')).toBeLessThan(command.indexOf('run build'));
});

/** Each package in the repo is in the install recipe, so a new package's dependencies arrive with the pull that adds it. */
test.skip.each(packages())('just install installs %s', dir => {
  expect(installRecipe()).toContain(`cd ${dir} && pnpm install`);
});
