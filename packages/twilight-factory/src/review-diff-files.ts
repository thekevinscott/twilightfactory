import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parsePatch, type StructuredPatchHunk } from 'diff';
import { marked } from 'marked';

export interface DiffLine {
  kind: 'add' | 'del' | 'ctx';
  old: number | null;
  new: number | null;
  text: string;
}
export interface DiffHunk {
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}
// `lines` is the file at the commit, so the page can reveal the unchanged lines around a hunk. A markdown file also
// carries its rendered HTML, which the card shows by default (#1928).
export interface DiffFile {
  path: string;
  hunks: DiffHunk[];
  lines: string[];
  markdown?: string;
}

const MARKDOWN = /\.(?:md|markdown)$/i;

export const withMarkdown = (file: DiffFile): DiffFile =>
  MARKDOWN.test(file.path) && file.lines.length > 0 ? { ...file, markdown: marked.parse(file.lines.join('\n'), { async: false }) } : file;

const AROUND = 3;
const KINDS: Record<string, DiffLine['kind']> = { '+': 'add', '-': 'del', ' ': 'ctx' };

// jsdiff already moves an empty side's start to the line after it, so each start is the first line's number.
export const numbered = (hunk: StructuredPatchHunk): DiffHunk => {
  let old = hunk.oldStart;
  let now = hunk.newStart;
  const lines = hunk.lines.flatMap(text => {
    const kind = KINDS[text[0] ?? ''];
    if (kind === undefined) {
      return [];
    }
    const line = { kind, old: kind === 'add' ? null : old, new: kind === 'del' ? null : now, text: text.slice(1) };
    if (kind !== 'add') {
      old += 1;
    }
    if (kind !== 'del') {
      now += 1;
    }
    return [line];
  });
  return { oldStart: hunk.oldStart, newStart: hunk.newStart, lines };
};

const NO_FILE = '/dev/null';

// Untrimmed: a diff's last line or a file's first can be whitespace.
const raw = async (cwd: string, args: string[]) => (await promisify(execFile)('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).stdout;

export const contents = async (cwd: string, commit: string, file: string) => {
  const text = await raw(cwd, ['show', `${commit}:${file}`]).catch(() => undefined);
  return text === undefined ? [] : text.replace(/\n$/, '').split('\n');
};

export const covers = (hunk: StructuredPatchHunk, line: number) => hunk.newStart <= line && line < hunk.newStart + hunk.newLines;

// The unchanged lines around `line`, numbered on the old side past the hunks above it.
export const around = (lines: string[], hunks: StructuredPatchHunk[], line: number): DiffHunk => {
  const shift = hunks.filter(hunk => hunk.newStart + hunk.newLines <= line).reduce((sum, hunk) => sum + hunk.newLines - hunk.oldLines, 0);
  const first = Math.max(1, line - AROUND);
  const last = Math.min(lines.length, line + AROUND);
  return {
    oldStart: first - shift,
    newStart: first,
    lines: Array.from({ length: last - first + 1 }, (_, i) => ({
      kind: 'ctx' as const,
      old: first + i - shift,
      new: first + i,
      text: lines[first + i - 1] ?? '',
    })),
  };
};

// A merge shows against its first parent, so it reads as the whole pull request.
export const changedFiles = async (cwd: string, commit: string, only: string | undefined) => {
  const patch = await raw(cwd, [
    'show',
    '--format=',
    '--no-color',
    '--no-ext-diff',
    '--no-renames',
    '--no-prefix',
    '--diff-merges=first-parent',
    commit,
    ...(only === undefined ? [] : ['--', only]),
  ]).catch(() => undefined);
  return patch === undefined
    ? undefined
    : parsePatch(patch).flatMap(file => {
        const name = file.newFileName === NO_FILE ? file.oldFileName : file.newFileName;
        return name === undefined ? [] : [{ path: name, hunks: file.hunks }];
      });
};
