import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Input, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { NewTest, TestNode } from "./new-tests.js";

export interface Body {
  lines: string[];
  rows: number[];
}

// One pull request's tests, or the tests from commits that came through none.
export interface Section {
  header: string;
  summary: string | undefined;
  fixes: string | undefined;
  tree: TestNode[];
}

// What j/k step through: each section's header, then its tests when it is open. File and describe rows are labels.
export type Stop = { kind: "section"; section: number } | { kind: "test"; index: number };

interface Table {
  theme: Theme;
  sections: Section[];
  open: Set<number>;
  stop: Stop | undefined;
  expanded: Set<number>;
  comments: Map<number, string[]>;
  input: Input | undefined;
  width: number;
}

const indent = (depth: number) => " ".repeat(1 + depth * 2);

const leaves = (tree: TestNode[]): number[] =>
  tree.flatMap(node => (node.kind === "group" ? leaves(node.children) : [node.index]));

export const stops = (sections: Section[], open: Set<number>): Stop[] =>
  sections.flatMap((section, index): Stop[] => [
    { kind: "section", section: index },
    ...(open.has(index) ? leaves(section.tree).map((test): Stop => ({ kind: "test", index: test })) : []),
  ]);

const SUMMARY_LINES = 2;

const summaryLines = (table: Table, summary: string | undefined) => {
  if (!summary) { return []; }
  const under = indent(1);
  const width = Math.max(10, table.width - under.length);
  const wrapped = wrapTextWithAnsi(summary, width);
  const shown = wrapped.slice(0, SUMMARY_LINES);
  if (wrapped.length > SUMMARY_LINES) { shown[SUMMARY_LINES - 1] = truncateToWidth(`${shown.at(-1)}…`, width, "…"); }
  return shown.map(line => table.theme.fg("dim", `${under}${line}`));
};

const highlight = (table: Table, row: string, selected: boolean) =>
  selected ? table.theme.inverse(truncateToWidth(row, table.width, undefined, true)) : row;

const testLines = (table: Table, test: NewTest, index: number, depth: number) => {
  const { theme, expanded, comments, input, width, stop } = table;
  const selected = stop?.kind === "test" && stop.index === index;
  const under = indent(depth + 2);
  const row = `${indent(depth)}${expanded.has(index) ? "▾" : "▸"} ${test.name}`;
  const lines = [highlight(table, row, selected)];
  if (expanded.has(index)) { lines.push(...test.source.split("\n").map(text => theme.fg("dim", `${under}${text}`)), ""); }
  lines.push(...(comments.get(index) ?? []).map(text => theme.fg("accent", `${under}» ${text}`)));
  if (input && selected) { lines.push(...input.render(Math.max(10, width - 15)).map(text => `${under}comment: ${text}`)); }
  return lines;
};

const fileName = (file: string) => file.slice(file.lastIndexOf("/") + 1);

// A file holding a single describe shares its row: `name.test.ts › Describe`.
const fileRow = (node: Extract<TestNode, { kind: "group" }>) => {
  const [only] = node.children;
  if (node.children.length === 1 && only?.kind === "group") { return { label: `${fileName(node.label)} › ${only.label}`, children: only.children }; }
  return { label: fileName(node.label), children: node.children };
};

const treeLines = (table: Table, tree: TestNode[], depth: number, lines: string[], rows: number[]) => {
  for (const node of tree) {
    if (node.kind === "group") {
      const { label, children } = depth === 1 ? fileRow(node) : node;
      const header = `${indent(depth)}${label}`;
      lines.push(depth === 1 ? table.theme.bold(header) : header);
      treeLines(table, children, depth + 1, lines, rows);
    } else {
      rows.push(lines.length);
      lines.push(...testLines(table, node.test, node.index, depth));
    }
  }
};

export const testRows = (table: Table): Body => {
  const { theme, sections, open, stop } = table;
  if (sections.length === 0) { return { lines: [theme.fg("dim", " No new tests in this range.")], rows: [] }; }
  const lines: string[] = [];
  const rows: number[] = [];
  for (const [index, section] of sections.entries()) {
    const opened = open.has(index);
    if (index > 0) { lines.push(""); }
    rows.push(lines.length);
    const header = ` ${opened ? "▾" : "▸"} ${section.header}`;
    lines.push(highlight(table, header, stop?.kind === "section" && stop.section === index), ...summaryLines(table, section.summary));
    if (!opened) { continue; }
    if (section.fixes) { lines.push(theme.fg("dim", `${indent(1)}${section.fixes}`)); }
    treeLines(table, section.tree, 1, lines, rows);
  }
  return { lines, rows };
};
