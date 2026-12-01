import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Container, Spacer, Text } from "@earendil-works/pi-tui";

const CHAT_NOTICE = "tf-notice";

// Pi's info notify replaces the previous status line, so back-to-back notices would hide each other (#375). Entries append and stay out of the model's context.
export const chatNotices = (pi: ExtensionAPI) => {
  pi.registerEntryRenderer<string>(CHAT_NOTICE, (entry, _options, theme) => {
    const notice = new Container();
    notice.addChild(new Spacer(1));
    notice.addChild(new Text(theme.fg("dim", entry.data ?? ""), 1, 0));
    return notice;
  });
  return (text: string) => pi.appendEntry(CHAT_NOTICE, text);
};

// A notice that starts with an issue or pull request number goes to that item in the pane, and to the issues a pull request closes, since the pane lists only issues. The rest go to chat.
export const noticeRouter = (
  attach: (numbers: number[], text: string) => void,
  closingIssues: (number: number) => Promise<number[]>,
  toChat: (text: string) => void,
  onError: (error: unknown) => void,
) => {
  const closes = new Map<number, Promise<number[]>>();
  const closedBy = (number: number) => {
    let lookup = closes.get(number);
    if (!lookup) {
      lookup = closingIssues(number);
      closes.set(number, lookup);
      lookup.catch(() => closes.delete(number));
    }
    return lookup;
  };
  return (text: string) => {
    const named = /^#(?<number>\d+)\b/.exec(text)?.groups?.number;
    if (named === undefined) {
      toChat(`tf: ${text}`);
      return;
    }
    const number = Number(named);
    closedBy(number).then(
      issues => attach([number, ...issues], text),
      (error: unknown) => {
        attach([number], text);
        onError(error);
      },
    );
  };
};
