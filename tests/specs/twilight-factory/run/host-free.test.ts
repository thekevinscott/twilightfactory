import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const src = new URL('../../../../packages/twilight-factory/src/', import.meta.url);

// Every package a module reaches through its relative imports, static or dynamic.
const reached = (entry: string) => {
  const seen = new Set<string>();
  const packages = new Map<string, string>();
  const walk = (file: string) => {
    if (seen.has(file)) {
      return;
    }
    seen.add(file);
    const code = readFileSync(fileURLToPath(new URL(file, src)), 'utf8');
    for (const { groups } of code.matchAll(/(?:from\s*|import\(\s*)["'](?<spec>[^"']+)["']/g)) {
      const spec = groups?.spec ?? '';
      if (!spec.startsWith('./')) {
        packages.set(spec, file);
        continue;
      }
      const next = spec.slice(2).replace(/\.js$/, '.ts');
      if (existsSync(fileURLToPath(new URL(next, src)))) {
        walk(next);
      }
    }
  };
  walk(entry);
  return [...packages].filter(([spec]) => spec.startsWith('@earendil-works/')).map(([spec, file]) => `${file} imports ${spec}`);
};

test.each(['core.ts', 'run.ts', 'state.ts'])('%s reaches no Pi module', entry => {
  expect(reached(entry)).toEqual([]);
});
