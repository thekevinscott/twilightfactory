import { type ExtensionContext, getSelectListTheme } from "@earendil-works/pi-coding-agent";
import { SelectList, truncateToWidth } from "@earendil-works/pi-tui";
import type { Kind } from "twilight-gh";

const items: { value: Kind; label: string }[] = [
  { value: "plain", label: "plain run" },
  { value: "measured", label: "measured run" },
];

const MENU_WIDTH = 24;

// A dropdown under the status row; picking a kind dispatches tests.yml on main.
export const openRunMenu = async (ctx: ExtensionContext, start: (kind: Kind) => Promise<void>) => {
  const kind = await ctx.ui.custom<Kind | undefined>(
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
  if (kind === undefined) { return; }
  try {
    await start(kind);
    ctx.ui.notify(`tf: started a ${kind} run on main`, "info");
  } catch (error) {
    ctx.ui.notify(`tf: couldn't start a ${kind} run: ${error instanceof Error ? error.message : String(error)}`, "warning");
  }
};
