/**
 * Specs drive tf only through its public surface: the `tf` CLI, the mod and pane, the review site and what tf does on GitHub and
 * git (#2367, #2370). A spec that imports a package's source tests internals, so this fails on any import of `packages/` or of a
 * workspace package from a file under `tests/specs/`. Shared helpers elsewhere under `tests/` don't count.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const specs = path.join(root, 'tests/specs');

const workspacePackages = () =>
  readdirSync(path.join(root, 'packages'), { recursive: true, encoding: 'utf8' })
    .filter(file => file.endsWith('package.json') && !file.includes('node_modules'))
    .map(file => JSON.parse(readFileSync(path.join(root, 'packages', file), 'utf8')).name as string)
    .filter(Boolean);

const specFiles = () =>
  readdirSync(specs, { recursive: true, encoding: 'utf8' })
    .filter(file => /\.(?:m?[jt]s|tsx?)$/.test(file) && !file.includes('node_modules'))
    .map(file => path.join(specs, file));

// Every module a file names: static and type imports, re-exports, `import()` and `require()`.
const imports = (source: string) =>
  [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(?<quote>['"])(?<specifier>[^'"]+)\k<quote>/g)].map(
    match => match.groups?.specifier as string,
  );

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
test('No spec under tests/specs imports from packages/ or a workspace package', () => {
  const names = workspacePackages();
  const offenders = specFiles().flatMap(file =>
    imports(readFileSync(file, 'utf8'))
      .filter(specifier => breaks(specifier, file, names))
      .map(specifier => `${path.relative(root, file)}: ${specifier}`),
  );
  expect(offenders).toEqual([]);
});
