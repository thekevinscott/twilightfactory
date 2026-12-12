/**
 * The review site is laid out like Claude Code with tf's mod: a chat column on the left and the tf pane on the right,
 * in Claude Code's terminal look (#2100). The mod, review, files and system tabs all sit in the right column, so the
 * site is one page (#2182).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, site), 'utf8');

const PAGES = ['index.html'];

/** Each page of the site has the same two columns, so moving between pages keeps the chat where it was. */
describe.skip('Every page of the review site', () => {
  /** The chat comes first, so it is the left column, and the tabs and their content are in the tf pane after it. */
  test.each(PAGES)('%s puts the chat on the left and its content in the tf pane on the right', name => {
    const html = read(name);
    const chat = html.search(/<aside class="chat"/);
    const pane = html.search(/<section class="pane"/);
    expect(chat).toBeGreaterThan(-1);
    expect(pane).toBeGreaterThan(chat);
    const inPane = html.slice(pane);
    expect(inPane).toMatch(/<nav class="pages"/);
    expect(inPane).toMatch(/<main /);
    expect(html).toMatch(/mountChat\(/);
  });
});

/** Claude Code runs in a terminal, so the site draws in monospace, with Claude Code's prompt box for the chat input. */
test.skip("The site draws in monospace, and the chat's input is Claude Code's prompt box", () => {
  const css = read('style.css');
  expect(css).toMatch(/body\s*\{[^}]*font:[^;}]*var\(--mono\)/);
  const html = read('index.html');
  expect(html).toMatch(/<form class="prompt">/);
  expect(read('chat.css')).toMatch(/\.prompt::before\s*\{[^}]*content:\s*">"/);
});
