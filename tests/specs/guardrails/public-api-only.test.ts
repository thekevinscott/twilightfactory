/**
 * Specs drive tf only through its public surface: the `tf` CLI, the mod and pane, the review site and what tf does on GitHub and
 * git (#2367, #2370). A spec that imports a package's source tests internals, so this fails on any import of `packages/` or of a
 * workspace package from a file under `tests/specs/`. Shared helpers elsewhere under `tests/` don't count.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const specs = path.join(root, 'tests/specs');

const packageJson = (dir: string) => path.join(root, dir, 'package.json');

const workspacePackages = () =>
  ['packages', 'packages/state-machines']
    .flatMap(parent => readdirSync(path.join(root, parent)).map(name => `${parent}/${name}`))
    .filter(dir => existsSync(packageJson(dir)))
    .map(dir => JSON.parse(readFileSync(packageJson(dir), 'utf8')).name as string);

const specFiles = () =>
  readdirSync(specs, { recursive: true, encoding: 'utf8' })
    .filter(file => /\.(?:m?[jt]s|tsx?)$/.test(file) && !file.includes('node_modules'))
    .map(file => path.join(specs, file));

// Every module a file names: static and type imports and re-exports at a line's start, so source text a spec writes out
// doesn't count, and `import()` and `require()` anywhere.
const imports = (source: string) =>
  [
    ...source.matchAll(/^\s*(?:import|export)\b[^;'"]*?(?<quote>['"])(?<specifier>[^'"]+)\k<quote>/gm),
    ...source.matchAll(/\b(?:import|require)\s*\(\s*(?<quote>['"])(?<specifier>[^'"]+)\k<quote>/g),
  ].map(match => match.groups?.specifier as string);

const breaks = (specifier: string, file: string, names: string[]) => {
  if (names.some(name => specifier === name || specifier.startsWith(`${name}/`))) {
    return true;
  }
  if (!specifier.startsWith('.')) {
    return false;
  }
  const target = path.relative(root, path.resolve(path.dirname(file), specifier));
  return target === 'packages' || target.startsWith(`packages${path.sep}`);
};

/** No spec imports tf's packages, by a relative path or by a workspace package's name, so every spec goes through the public surface. */
test.skip('No spec under tests/specs imports from packages/ or a workspace package', () => {
  const names = workspacePackages();
  const offenders = specFiles().flatMap(file =>
    imports(readFileSync(file, 'utf8'))
      .filter(specifier => breaks(specifier, file, names))
      .map(specifier => `${path.relative(root, file)}: ${specifier}`),
  );
  expect(offenders).toEqual([]);
});
