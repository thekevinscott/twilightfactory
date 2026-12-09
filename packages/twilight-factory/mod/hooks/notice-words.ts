// The words tf shows for a notice line, shared by the mod and the review site's toasts (#2109).

// A notice that names an issue or pull request belongs to its row, not the chat (notices.ts).
export const noticeText = (line: string) => /^notice: (?!#\d)(?<text>.+)$/.exec(line)?.groups?.text;

// A notice whose tail is a process's output shows in the chat as tf's fixed words; the output goes to the pane's
// error rows (#849). tf's own reasons for not pulling stay in the chat. A sweep notice marks its output with a fixed
// reason, which stays (#852). A failed pull of main or rebuild shows a fixed label in the rows, never its stderr (#1826,
// #2310).
const OUTPUT: [RegExp, string?, string?][] = [
  [/^after_pull failed: (?<output>.+)$/, 'rebuild after pull failed', 'rebuild after pull failed'],
  [
    /^did not pull main: (?!uncommitted changes$|the checkout is on |There is no tracking information for main$)(?<output>.+)$/,
    'did not pull main',
    "couldn't pull main",
  ],
  [/^(?<fixed>.+?: (?:git|process check) failed): (?<output>.+)$/],
];

export const chatNotice = (text: string) => {
  for (const [pattern, fixed, label] of OUTPUT) {
    const groups = pattern.exec(text)?.groups;
    if (groups?.output) {
      return { text: fixed ?? groups.fixed ?? text, output: label ?? groups.output };
    }
  }
  return { text };
};
