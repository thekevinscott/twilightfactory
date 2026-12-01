import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Input, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { NewTest, TestNode } from "./new-tests.js";

export interface Body {
  lines: string[];
  rows: number[];
}

interface Table {
  theme: Theme;
  tree: TestNode[];
  selected: number;
  expanded: Set<number>;
  comments: Map<number, string[]>;
  input: Input | undefined;
  width: number;
}

const pad = (text: string, width: number) => text + " ".repeat(Math.max(0, width - visibleWidth(text)));

const indent = (depth: number) => " ".repeat(1 + depth * 2);

// The test indexes in the order the tree shows them; j/k step through these, not the group headers.
export const leaves = (tree: TestNode[]): number[] =>
  tree.flatMap(node => (node.kind === "group" ? leaves(node.children) : [node.index]));

const label = (depth: number, open: boolean, test: NewTest) => `${indent(depth)}${open ? "▾" : "▸"} ${test.name}`;

const labelWidth = (tree: TestNode[], depth: number): number =>
  Math.max(0, ...tree.map(node => (node.kind === "group" ? labelWidth(node.children, depth + 1) : visibleWidth(label(depth, false, node.test)))));

const testLines = (table: Table, test: NewTest, index: number, depth: number, nameWidth: number, current: number | undefined) => {
  const { theme, expanded, comments, input, width } = table;
  const under = indent(depth + 2);
  const line = theme.fg("dim", `:${test.line}`);
  const row = `${pad(label(depth, expanded.has(index), test), nameWidth)}  ${test.summary}  ${line}`;
  const lines = [index === current ? theme.inverse(truncateToWidth(row, width, undefined, true)) : row];
  if (expanded.has(index)) { lines.push(...test.source.split("\n").map(text => theme.fg("dim", `${under}${text}`)), ""); }
  lines.push(...(comments.get(index) ?? []).map(text => theme.fg("accent", `${under}» ${text}`)));
  if (input && index === current) { lines.push(...input.render(Math.max(10, width - 15)).map(text => `${under}comment: ${text}`)); }
  return lines;
};

export const testRows = (table: Table): Body => {
  const { theme, tree, selected } = table;
  if (tree.length === 0) { return { lines: [theme.fg("dim", " No new tests in this range.")], rows: [] }; }
  const lines: string[] = [];
  const rows: number[] = [];
  const nameWidth = Math.min(64, labelWidth(tree, 0));
  const current = leaves(tree)[selected];
  const walk = (nodes: TestNode[], depth: number) => {
    for (const node of nodes) {
      if (node.kind === "group") {
        const header = `${indent(depth)}${node.label}`;
        lines.push(depth === 0 ? theme.bold(header) : header);
        walk(node.children, depth + 1);
      } else {
        rows.push(lines.length);
        lines.push(...testLines(table, node.test, node.index, depth, nameWidth, current));
      }
    }
  };
  walk(tree, 0);
  return { lines, rows };
};
