import path from 'node:path';
import { git } from './implementors/action.js';

const README = 'packages/state-machines/*/README.md';
const CHANGED_NODE = 'classDef changed fill:#fde047,stroke:#a16207,color:#000';
const CHANGED_EDGE = 'stroke:#eab308,stroke-width:3px';
const EDGE = /^(?<from>.+?)\s*(?<arrow>--\s.*?\s-->|-->(?:\|[^|]*\|)?|==>|-\.->|---)\s*(?<to>.+)$/;
const NODE = /^(?<id>[\w-]+)(?<shape>.*)$/;
const DIRECTIVE = /^(?:flowchart|graph|classDef|class|linkStyle|style|%%)\b/;

export const mermaidLines = (text: string) => {
  const lines = text.split('\n');
  const start = lines.findIndex(line => line.trim() === '```mermaid');
  if (start < 0) {
    return [];
  }
  const end = lines.findIndex((line, index) => index > start && line.trimStart().startsWith('```'));
  return lines.slice(start + 1, end < 0 ? undefined : end);
};

const parse = (block: string[]) => {
  const nodes = new Map<string, string>();
  const edges: { key: string; line: string; from: string; to: string; arrow: string }[] = [];
  const node = (token: string) => {
    const { id = token, shape = '' } = token.trim().match(NODE)?.groups ?? {};
    if (shape || !nodes.has(id)) {
      nodes.set(id, shape);
    }
    return id;
  };
  for (const raw of block) {
    const line = raw.trim();
    if (!line || DIRECTIVE.test(line)) {
      continue;
    }
    const edge = line.match(EDGE)?.groups;
    if (!edge) {
      node(line);
      continue;
    }
    const from = node(edge.from ?? '');
    const to = node(edge.to ?? '');
    edges.push({ key: `${from} ${edge.arrow} ${to}`, line, from, to, arrow: edge.arrow ?? '' });
  }
  return { nodes, edges };
};

export interface MachineGraph {
  nodes: { id: string; label: string; decision: boolean }[];
  edges: { from: string; to: string; label: string }[];
}

const shapeLabel = (shape: string) => (shape.trim().match(/^[[{(]+"?(?<label>.*?)"?[\]})]+$/)?.groups?.label ?? '').replaceAll(/<br\s*\/?>/g, '\n');

const arrowLabel = (arrow: string) => (arrow.match(/^--\s(?<label>.*?)\s-->$/) ?? arrow.match(/\|(?<label>[^|]*)\|/))?.groups?.label?.trim() ?? '';

// A machine's diagram as its README draws it, for the system tab to lay out (#2534).
export const machineGraph = (readme: string): MachineGraph => {
  const { nodes, edges } = parse(mermaidLines(readme));
  return {
    nodes: [...nodes].map(([id, shape]) => ({ id, label: shapeLabel(shape) || id, decision: shape.startsWith('{') })),
    edges: edges.map(({ from, to, arrow }) => ({ from, to, label: arrowLabel(arrow) })),
  };
};

const quote = (item: string) => `\`${item}\``;

const fence = (lines: string[]) => ['```mermaid', ...lines, '```'].join('\n');

// Before and After diagrams of a changed machine for its PR's body, with what changed colored in After.
const compare = (name: string, before: string[], after: string[]) => {
  const old = parse(before);
  const now = parse(after);
  const indent = after.find(line => /^\s+\S/.test(line))?.match(/^\s+/)?.[0] ?? '    ';
  const nodes = [...now.nodes].filter(([id, shape]) => old.nodes.get(id) !== shape).map(([id]) => id);
  const oldEdges = new Set(old.edges.map(({ key }) => key));
  const newEdges = new Set(now.edges.map(({ key }) => key));
  const links = now.edges.flatMap(({ key }, index) => (oldEdges.has(key) ? [] : [index]));
  const removed = [
    ...[...old.nodes].filter(([id]) => !now.nodes.has(id)).map(([id, shape]) => `${id}${shape}`),
    ...old.edges.filter(({ key }) => !newEdges.has(key)).map(({ line }) => line),
  ];
  const marks = [
    ...(nodes.length > 0 ? [CHANGED_NODE, `class ${nodes.join(',')} changed`] : []),
    ...links.map(index => `linkStyle ${index} ${CHANGED_EDGE}`),
  ].map(line => `${indent}${line}`);
  return [
    `## ${name} machine`,
    `### Before\n\n${fence(before)}`,
    `### After\n\n${fence([...after, ...marks])}`,
    ...(removed.length > 0 ? [`Removed: ${removed.map(quote).join(', ')}`] : []),
  ].join('\n\n');
};

const show = (dir: string, ref: string, file: string) => git(dir, 'show', `${ref}:${file}`).catch(() => '');

// Compared with where the branch left main, so changes landed on main since don't show as this PR's.
export const machineDiagrams = async (dir: string) => {
  const base = await git(dir, 'merge-base', 'origin/main', 'HEAD');
  const files = (await git(dir, 'diff', '--name-only', base, 'HEAD', '--', README)).split('\n').filter(Boolean);
  const sections = await Promise.all(
    files.map(async file => {
      const before = mermaidLines(await show(dir, base, file));
      const after = mermaidLines(await show(dir, 'HEAD', file));
      if (after.length === 0 || before.join('\n') === after.join('\n')) {
        return;
      }
      return compare(path.basename(path.dirname(file)), before, after);
    }),
  );
  return sections.filter(section => section !== undefined).join('\n\n');
};
