import { type Dirent, existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const github = 'https://github.com/thekevinscott/twilightfactory';

// TF_DOCS_TESTS and TF_DOCS_PACKAGES point the build at fixture trees in tests/specs/docs.
const tests = process.env.TF_DOCS_TESTS ?? fileURLToPath(new URL('../../../tests', import.meta.url));
const packages = process.env.TF_DOCS_PACKAGES ?? fileURLToPath(new URL('../..', import.meta.url));

interface Entry {
  name: string;
  doc?: string;
  children?: Entry[];
}

export interface Spec {
  // The page's route under internals/, such as twilight-factory/review/flag.
  route: string;
  // The file's path in the repository, such as tests/specs/twilight-factory/review/flag.test.ts.
  file: string;
  doc?: string;
  entries: Entry[];
}

export interface Area {
  // The area's route under internals/, such as twilight-factory or packages/gh.
  route: string;
  // Its README in the repository, such as tests/specs/twilight-factory/README.md.
  readme: string;
  intro?: string;
  specs: Spec[];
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

const strip = (comment: string): string =>
  comment
    .slice(3, -2)
    .split('\n')
    .map(line => line.replace(/^\s*\* ?/, ''))
    .join('\n')
    .trim();

const docs = (source: ts.SourceFile, at: number): string[] =>
  (ts.getLeadingCommentRanges(source.text, at) ?? [])
    .map(range => source.text.slice(range.pos, range.end))
    .filter(text => text.startsWith('/**') && text !== '/**/')
    .map(strip);

const collect = (node: ts.Node, source: ts.SourceFile): Entry[] => {
  const entries: Entry[] = [];
  const visit = (child: ts.Node): void => {
    if (ts.isCallExpression(child)) {
      const kind = callee(child.expression);
      const name = child.arguments[0] && label(child.arguments[0], source);
      if (kind && name !== undefined) {
        const doc = docs(source, child.getFullStart()).at(-1);
        if (kind === 'describe' || kind === 'suite') {
          entries.push({ name, doc, children: child.arguments.flatMap(arg => collect(arg, source)) });
        } else {
          entries.push({ name, doc });
        }
        return;
      }
    }
    ts.forEachChild(child, visit);
  };
  ts.forEachChild(node, visit);
  return entries;
};

const parse = (full: string, file: string, route: string): Spec => {
  const source = ts.createSourceFile(full, readFileSync(full, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  // The file's doc is the comment it opens with; a describe or test owns the last doc comment before it.
  const [doc] = docs(source, 0);
  const entries = collect(source, source);
  const [first] = entries;
  const [statement] = source.statements;
  if (first && first.doc === doc && statement && docs(source, statement.getFullStart()).length < 2) {
    first.doc = undefined;
  }
  return { route, file, doc, entries };
};

const testFiles = (dir: string): string[] => {
  try {
    return readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter(file => file.endsWith('.test.ts'))
      .map(file => file.split(path.sep).join('/'))
      .sort();
  } catch {
    return [];
  }
};

// A README opens with its own heading for GitHub; the area page has one already.
const intro = (readme: string): string | undefined =>
  existsSync(readme)
    ? readFileSync(readme, 'utf8')
        .replace(/^#\s[^\n]*\n/, '')
        .trim()
    : undefined;

const stem = (file: string): string => file.replace(/\.test\.ts$/, '');

// One area per folder under tests/specs, one for tests/budget, and one per package with a tests folder.
const testAreas = (): Area[] => {
  const areas = new Map<string, Area>();
  const files = testFiles(path.join(tests, 'specs'));
  for (const file of files) {
    const nested = file.includes('/');
    const top = nested ? file.split('/')[0] : 'specs';
    const dir = nested ? path.join('specs', top) : 'specs';
    let area = areas.get(top);
    if (!area) {
      area = { route: top, readme: path.posix.join('tests', dir, 'README.md'), intro: intro(path.join(tests, dir, 'README.md')), specs: [] };
      areas.set(top, area);
    }
    area.specs.push(parse(path.join(tests, 'specs', file), path.posix.join('tests/specs', file), nested ? stem(file) : path.posix.join('specs', stem(file))));
  }
  const budget = testFiles(path.join(tests, 'budget'));
  if (budget.length > 0) {
    areas.set('budget', {
      route: 'budget',
      readme: 'tests/budget/README.md',
      intro: intro(path.join(tests, 'budget', 'README.md')),
      specs: budget.map(file => parse(path.join(tests, 'budget', file), path.posix.join('tests/budget', file), path.posix.join('budget', stem(file)))),
    });
  }
  return Array.from(areas.values());
};

const packageDirs = (dir: string, at = ''): string[] => {
  let entries: Dirent[];
  try {
    entries = readdirSync(path.join(dir, at), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter(entry => entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.'))
    .flatMap(entry => (entry.name === 'tests' ? [at] : packageDirs(dir, at ? path.posix.join(at, entry.name) : entry.name)))
    .filter(found => found !== '')
    .sort();
};

const packageAreas = (): Area[] =>
  packageDirs(packages)
    .map(pkg => {
      const dir = path.join(packages, pkg, 'tests');
      return {
        route: path.posix.join('packages', pkg),
        readme: path.posix.join('packages', pkg, 'tests/README.md'),
        intro: intro(path.join(dir, 'README.md')),
        specs: testFiles(dir).map(file =>
          parse(path.join(dir, file), path.posix.join('packages', pkg, 'tests', file), path.posix.join('packages', pkg, stem(file))),
        ),
      };
    })
    .filter(area => area.specs.length > 0);

export const areas = (): Area[] => [...testAreas(), ...packageAreas()];

export const specs = (): Spec[] => areas().flatMap(area => area.specs);

// Backslash-escapes every ASCII punctuation mark, so a test name renders as written.
const escapeMarkdown = (text: string): string => text.replace(/[\\`*_{}[\]()#+\-.!|<>&~"'=:$@^%,;?/]/g, '\\$&');

// Outside code spans, #N links to its issue and < is escaped, so prose such as `<name>` isn't read as HTML.
const linkIssues = (text: string): string =>
  text
    .split(/(?<code>`[^`]*`)/)
    .map(part =>
      part.startsWith('`')
        ? part
        : part.replace(/</g, '&lt;').replace(/(?<before>^|[^\w&/[])#(?<issue>\d+)\b/g, `$<before>[#$<issue>](${github}/issues/$<issue>)`),
    )
    .join('');

const indent = (text: string, depth: number): string => {
  const pad = ' '.repeat(depth);
  return text
    .split('\n')
    .map(line => (line ? pad + line : line))
    .join('\n');
};

const list = (entries: Entry[], depth = 0): string =>
  entries
    .map(entry => {
      const name = escapeMarkdown(entry.name);
      const head = entry.children ? `**${name}**` : name;
      const parts = [indent(`- ${head}`, depth)];
      if (entry.doc) {
        parts.push(indent(linkIssues(entry.doc), depth + 2));
      }
      if (entry.children?.length) {
        parts.push(list(entry.children, depth + 2));
      }
      return parts.join('\n\n');
    })
    .join('\n\n');

// v-pre keeps Vue from reading braces in names and prose as interpolation.
const pre = (parts: (string | undefined)[]): string => `::: v-pre\n${parts.filter(Boolean).join('\n\n')}\n:::\n`;

const sourceLink = (file: string): string => `[${file}](${github}/blob/main/${file})`;

export const page = (spec: Spec): string => `# ${spec.route}\n\n${sourceLink(spec.file)}\n\n${pre([spec.doc && linkIssues(spec.doc), list(spec.entries)])}`;

const summary = (doc: string | undefined): string => (doc ? doc.split(/\n\s*\n/)[0].replace(/\s*\n\s*/g, ' ') : '');

// A README's relative links point into the repository, so they go to GitHub.
const repoLinks = (text: string, dir: string): string =>
  text.replace(/\]\((?<target>[^)#:]+)\)/g, (_, target: string) => `](${github}/blob/main/${path.posix.normalize(path.posix.join(dir, target))})`);

export const areaPage = (area: Area): string => {
  const files = area.specs
    .map(spec => {
      const text = summary(spec.doc);
      const link = `- [${escapeMarkdown(spec.route.slice(area.route.length + 1))}](/internals/${spec.route})`;
      return text ? `${link}: ${linkIssues(text)}` : link;
    })
    .join('\n');
  return `# ${area.route}\n\n${pre([area.intro && linkIssues(repoLinks(area.intro, path.posix.dirname(area.readme))), sourceLink(area.readme), files])}`;
};

export const pages = (): { route: string; content: string }[] =>
  areas().flatMap(area => {
    const out = [{ route: path.posix.join(area.route, 'index'), content: areaPage(area) }];
    for (const spec of area.specs) {
      out.push({ route: spec.route, content: page(spec) });
    }
    return out;
  });

interface Item {
  text: string;
  link?: string;
  collapsed?: boolean;
  items: Item[];
}

const group = (items: Item[], text: string): Item => {
  let found = items.find(item => item.items.length > 0 && item.text === text);
  if (!found) {
    found = { text, collapsed: true, items: [] };
    items.push(found);
  }
  return found;
};

const walk = (items: Item[], folders: string[]): Item[] => folders.reduce((at, folder) => group(at, folder).items, items);

export const sidebar = (all: Area[]): Item[] => {
  const root: Item[] = [];
  for (const area of all) {
    const parts = area.route.split('/');
    const node = group(walk(root, parts.slice(0, -1)), parts.at(-1) as string);
    node.link = `/internals/${area.route}/`;
    const routes = area.specs.map(spec => spec.route);
    for (const route of routes) {
      const rest = route.slice(area.route.length + 1).split('/');
      walk(node.items, rest.slice(0, -1)).push({ text: rest.at(-1) as string, link: `/internals/${route}`, items: [] });
    }
  }
  return root;
};
