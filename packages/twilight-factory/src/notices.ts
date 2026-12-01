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
