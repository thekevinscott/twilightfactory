import { type ExtensionContext, getSelectListTheme } from "@earendil-works/pi-coding-agent";
import { SelectList, truncateToWidth } from "@earendil-works/pi-tui";
import type { Kind } from "twilight-gh";

const MENU_WIDTH = 24;

// The status row's menu: picking a kind dispatches tests.yml on main.
export const openRunMenu = async (
  ctx: ExtensionContext,
  start: (kind: Kind) => Promise<void>,
) => {
  const items: { value: Kind; label: string }[] = [
    { value: "plain", label: "plain run" },
    { value: "measured", label: "measured run" },
  ];
  const choice = await ctx.ui.custom<Kind | undefined>(
    (_ui, theme, _keybindings, done) => {
      const list = new SelectList(items, items.length, getSelectListTheme());
      list.onSelect = item => done(item.value as Kind);
      list.onCancel = () => done(undefined);
      const rule = (width: number) => theme.fg("borderMuted", "─".repeat(width));
      return {
        invalidate: () => list.invalidate(),
        handleInput: (data: string) => list.handleInput(data),
        render: (width: number) => [rule(width), ...list.render(width), rule(width)].map(line => truncateToWidth(line, width)),
      };
    },
    { overlay: true, overlayOptions: { anchor: "top-left", row: 1, col: 1, width: MENU_WIDTH } },
  );
  if (choice === undefined) { return; }
  try {
    await start(choice);
    ctx.ui.notify(`tf: started a ${choice} run on main`, "info");
  } catch (error) {
    ctx.ui.notify(`tf: couldn't start a ${choice} run: ${error instanceof Error ? error.message : String(error)}`, "warning");
  }
};
