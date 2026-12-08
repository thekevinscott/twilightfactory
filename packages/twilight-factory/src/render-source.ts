import path from "node:path";
import { marked } from "marked";
import {
  type BundledLanguage,
  bundledLanguages,
  codeToTokens,
  getTokenStyleObject,
  type SpecialLanguage,
  stringifyTokenStyle,
  type ThemedToken,
} from "shiki";
import type { RepoEntry } from "./repo-files.js";

const THEME = "github-dark";
const MARKDOWN = /\.(?:md|markdown)$/i;

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ESCAPES[char] ?? char);

const known = (name: string): name is BundledLanguage => name !== "" && Object.hasOwn(bundledLanguages, name);

const language = (file: string): BundledLanguage | SpecialLanguage => {
  const name = path.basename(file).toLowerCase();
  const ext = path.extname(name).slice(1);
  if (known(ext)) { return ext; }
  return known(name) ? name : "text";
};

const span = (token: ThemedToken) => {
  const style = stringifyTokenStyle(getTokenStyleObject(token));
  return style ? `<span style="${escapeHtml(style)}">${escapeHtml(token.content)}</span>` : escapeHtml(token.content);
};

// One HTML string per line; a file's last newline ends its last line rather than starting another.
const highlight = async (file: string, text: string) => {
  const { tokens } = await codeToTokens(text.replace(/\r?\n$/, ""), { lang: language(file), theme: THEME });
  return tokens.map(line => line.map(span).join(""));
};

const markdown = (text: string) => marked.parse(text, { async: false });

// What the file browser page draws: a folder's entries and README, or a file's highlighted lines and, for markdown,
// its rendered HTML (#1629).
export const renderEntry = async (entry: RepoEntry) => {
  if (entry.kind === "tree") {
    const { readme } = entry;
    const html = readme && (MARKDOWN.test(readme.name) ? markdown(readme.text) : `<pre>${escapeHtml(readme.text)}</pre>`);
    return { kind: entry.kind, path: entry.path, entries: entry.entries, readme: html ?? null };
  }
  if (entry.text === null) { return { kind: entry.kind, path: entry.path, size: entry.size, lines: null, markdown: null }; }
  return {
    kind: entry.kind,
    path: entry.path,
    size: entry.size,
    lines: await highlight(entry.path, entry.text),
    markdown: MARKDOWN.test(entry.path) ? markdown(entry.text) : null,
  };
};
