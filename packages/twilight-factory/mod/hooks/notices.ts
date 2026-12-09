import type { EngineInterface } from 'claude-code';

import { spawn } from './home';

const unitOf = (repo: string) => `tf-run-${repo.replaceAll(/[^A-Za-z0-9]+/g, '-')}`;

export const eachLine = async (chunks: AsyncIterable<{ stream: string; text: string }>, onLine: (line: string) => void) => {
  let partial = '';
  for await (const { stream, text } of chunks) {
    if (stream !== 'stdout') {
      continue;
    }
    const whole = (partial + text).split('\n');
    partial = whole.pop() ?? '';
    for (const line of whole) {
      onLine(line);
    }
  }
};

// A notice that names an issue or pull request belongs to its row, not the chat (notices.ts).
const noticeText = (line: string) => /^notice: (?!#\d)(?<text>.+)$/.exec(line)?.groups?.text;

// A notice whose tail is a process's output shows in the chat as tf's fixed words; the output goes to the pane's
// error rows (#849). tf's own reasons for not pulling stay in the chat. A sweep notice marks its output with a fixed
// reason, which stays (#852). A failed pull of main shows a fixed label in the rows, never git's stderr (#1826).
const OUTPUT: [RegExp, string?, string?][] = [
  [/^after_pull failed: (?<output>.+)$/, 'rebuild after pull failed'],
  [
    /^did not pull main: (?!uncommitted changes$|the checkout is on |There is no tracking information for main$)(?<output>.+)$/,
    'did not pull main',
    "couldn't pull main",
  ],
  [/^(?<fixed>.+?: (?:git|process check) failed): (?<output>.+)$/],
];

const chatNotice = (text: string) => {
  for (const [pattern, fixed, label] of OUTPUT) {
    const groups = pattern.exec(text)?.groups;
    if (groups?.output) {
      return { text: fixed ?? groups.fixed ?? text, output: label ?? groups.output };
    }
  }
  return { text };
};

// tf run prints main's state when it changes, and `changed:` when GitHub's open issue list does (#670).
const changed = (line: string) => /^(?:main|changed): /.test(line);

interface Listeners {
  // GitHub changed.
  onChange: () => void;
  // Every line.
  onLine?: (line: string) => void;
  // A notice's process output, or undefined once main pulls again.
  onOutput?: (output: string | undefined) => void;
  // The loop is exiting on new code, and systemd starts it again (run.ts, #1278).
  onRestart?: () => void;
}

// tf run writes its notices to its unit's journal. Following from now on shows each once, as they come, with
// nothing kept.
export async function followNotices($: EngineInterface, repo: string, { onChange, onLine, onOutput, onRestart }: Listeners) {
  const journal = spawn($, { argv: ['journalctl', '--user', `--unit=${unitOf(repo)}`, '--follow', '--lines=0', '--output=cat'] });
  // Screen-only: a restarted loop forgets what it printed and prints it again, so the chat skips what an earlier run
  // already posted (#2237). Within one run the loop dedupes its own notices.
  const earlier = new Set<string>();
  const thisRun = new Set<string>();
  await eachLine(journal, line => {
    onLine?.(line);
    if (changed(line)) {
      onChange();
    }
    if (line === 'tf: exiting: its code changed') {
      for (const shown of thisRun) {
        earlier.add(shown);
      }
      thisRun.clear();
      onRestart?.();
    }
    const text = noticeText(line);
    if (!text) {
      return;
    }
    const notice = chatNotice(text);
    if (!earlier.has(notice.text)) {
      $.ui.log(`tf: ${notice.text}`);
    }
    thisRun.add(notice.text);
    if (notice.output) {
      onOutput?.(notice.output);
    } else if (text.startsWith('pulled main')) {
      onOutput?.(undefined);
    }
  });
}
