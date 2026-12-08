import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const github = 'https://github.com/thekevinscott/twilightfactory';

// TF_DOCS_TESTS points the build at a fixture tree in tests/specs/docs.
const tests = process.env.TF_DOCS_TESTS ?? fileURLToPath(new URL('../../../tests', import.meta.url));

interface Entry {
  name: string;
  children?: Entry[];
}

export interface Spec {
  // The page's route under internals/, such as twilight-factory/review/flag.
  route: string;
  // The file's path under tests/, such as specs/twilight-factory/review/flag.test.ts.
  file: string;
  entries: Entry[];
}

const kinds = new Set(['describe', 'suite', 'it', 'test']);

const callee = (node: ts.Expression): string | undefined => {
  let at = node;
  while (ts.isCallExpression(at) || ts.isPropertyAccessExpression(at)) {
    at = at.expression;
  }
  return ts.isIdentifier(at) && kinds.has(at.text) ? at.text : undefined;
};

const label = (node: ts.Expression, source: ts.SourceFile): string | undefined => {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return ts.isTemplateExpression(node) ? node.getText(source).slice(1, -1) : undefined;
};

const collect = (node: ts.Node, source: ts.SourceFile): Entry[] => {
  const entries: Entry[] = [];
  const visit = (child: ts.Node): void => {
    if (ts.isCallExpression(child)) {
      const kind = callee(child.expression);
      const name = child.arguments[0] && label(child.arguments[0], source);
      if (kind && name !== undefined) {
        if (kind === 'describe' || kind === 'suite') {
          entries.push({ name, children: child.arguments.flatMap((arg) => collect(arg, source)) });
        } else {
          entries.push({ name });
        }
        return;
      }
    }
    ts.forEachChild(child, visit);
  };
  ts.forEachChild(node, visit);
  return entries;
};

const read = (dir: string): Spec[] => {
  let files: string[];
  try {
    files = readdirSync(path.join(tests, dir), { recursive: true, encoding: 'utf8' });
  } catch {
    return [];
  }
  return files
    .filter((file) => file.endsWith('.test.ts'))
    .sort()
    .map((file) => {
      const full = path.join(tests, dir, file);
      const source = ts.createSourceFile(full, readFileSync(full, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
      const relative = file.split(path.sep).join('/');
      const route = relative.replace(/\.test\.ts$/, '');
      return { route: dir === 'budget' ? `budget/${route}` : route, file: `${dir}/${relative}`, entries: collect(source, source) };
    });
};

export const specs = (): Spec[] => [...read('specs'), ...read('budget')];

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const list = (entries: Entry[]): string =>
  `<ul>${entries
    .map((entry) =>
      entry.children ? `<li><strong>${escapeHtml(entry.name)}</strong>${list(entry.children)}</li>` : `<li>${escapeHtml(entry.name)}</li>`,
    )
    .join('')}</ul>`;

// One line of raw HTML under v-pre, so names with braces, pipes or markdown pass through as written.
export const page = (spec: Spec): string =>
  `# ${spec.route}\n\n[tests/${spec.file}](${github}/blob/main/tests/${spec.file})\n\n<div v-pre>${list(spec.entries)}</div>\n`;

interface Item {
  text: string;
  link?: string;
  collapsed?: boolean;
  items?: Item[];
}

export const sidebar = (all: Spec[]): Item[] => {
  const root: Item[] = [];
  for (const spec of all) {
    const parts = spec.route.split('/');
    let items = root;
    const folders = parts.slice(0, -1);
    for (const part of folders) {
      let group = items.find((item) => item.items && item.text === part);
      if (!group) {
        group = { text: part, collapsed: true, items: [] };
        items.push(group);
      }
      items = group.items as Item[];
    }
    items.push({ text: parts.at(-1) as string, link: `/internals/${spec.route}` });
  }
  return root;
};
