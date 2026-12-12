/**
 * The incidents page records each failure seen in practice, and the specs that reproduce one point back to it (#1691).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const page = path.join(root, 'packages/docs/incidents.md');
const helper = path.join(root, 'tests/incidents.ts');
const link = 'https://github.com/thekevinscott/twilightfactory/blob/main/packages/docs/incidents.md';

const expected: Record<string, { observed: string; specs: string[]; mentions: string[] }> = {
  '2026-12-07-main-hung-on-first-go': {
    observed: '2026-12-07T16:51:00-05:00',
    specs: ['packages/gh/tests/app.test.ts', 'tests/specs/reliability/run/app-denied.test.ts'],
    mentions: ['#1574', '#1683'],
  },
  '2026-12-08-fix-agent-not-restarted': {
    observed: '2026-12-08T00:48:00-05:00',
    specs: [],
    mentions: ['#1678'],
  },
};

const sections = (markdown: string): Map<string, string> => {
  const found = new Map<string, string>();
  for (const part of markdown.split(/^## /m).slice(1)) {
    const [heading = '', ...body] = part.split('\n');
    found.set(heading.trim(), body.join('\n'));
  }
  return found;
};

const specFiles = (): string[] =>
  ['tests', 'packages'].flatMap(dir =>
    readdirSync(path.join(root, dir), { recursive: true, encoding: 'utf8' })
      .filter(file => file.endsWith('.test.ts') && !file.split(path.sep).includes('node_modules'))
      .map(file => `${dir}/${file.split(path.sep).join('/')}`),
  );

const tagged = (): Map<string, string[]> => {
  const byId = new Map<string, string[]>();
  for (const file of specFiles()) {
    const matches = readFileSync(path.join(root, file), 'utf8').matchAll(/\bincident\('(?<id>[^']+)'\)/g);
    for (const match of matches) {
      const id = match.groups?.id as string;
      byId.set(id, [...new Set([...(byId.get(id) ?? []), file])]);
    }
  }
  return byId;
};

/** Each entry gives its id as heading, when it was seen, a plain description, the specs that reproduce it and the issues it led to. */
test.skip('The docs incidents page has an entry per incident: its id, when it was observed, a description and the specs that reproduce it', () => {
  expect(existsSync(page)).toBe(true);
  const entries = sections(readFileSync(page, 'utf8'));
  for (const [id, { observed, specs, mentions }] of Object.entries(expected)) {
    const body = entries.get(id);
    expect(body, id).toBeDefined();
    expect(body, id).toContain(observed);
    for (const text of [...specs, ...mentions]) {
      expect(body, id).toContain(text);
    }
    const description = (body ?? '').split('\n').find(line => /^[A-Z]/.test(line.trim()));
    expect(description, id).toBeDefined();
  }
});

/** The `incident()` helper tags a spec with its incident's metadata, and every tagged spec must be listed in that incident's entry, so the two can't drift apart. */
test.skip("A spec written for an observed failure carries its incident's id, observed time and a link to its entry", async () => {
  expect(existsSync(helper)).toBe(true);
  const { incident } = await import(helper);
  for (const [id, { observed }] of Object.entries(expected)) {
    expect(incident(id)).toEqual({ meta: { incident: { id, observed, link: `${link}#${id}` } } });
  }

  const entries = sections(readFileSync(page, 'utf8'));
  const byId = tagged();
  for (const [id, { specs }] of Object.entries(expected)) {
    expect(byId.get(id) ?? [], id).toEqual(expect.arrayContaining(specs));
  }
  for (const [id, files] of byId) {
    const body = entries.get(id);
    expect(body, id).toBeDefined();
    expect(body, id).toContain(expected[id]?.observed ?? incident(id).meta.incident.observed);
    for (const file of files) {
      expect(body, `${id} lists ${file}`).toContain(file);
    }
  }
});
