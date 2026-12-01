import { type ExtensionContext, getSelectListTheme } from "@earendil-works/pi-coding-agent";
import { SelectList, truncateToWidth } from "@earendil-works/pi-tui";
import type { Kind } from "twilight-gh";

type Item = Kind | "auto";

const items = (auto: boolean): { value: Item; label: string }[] => [
  { value: "plain", label: "plain run" },
  { value: "measured", label: "measured run" },
  { value: "auto", label: `auto mode: ${auto ? "on" : "off"}` },
];

const MENU_WIDTH = 24;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

// A dropdown under the status row; picking a kind dispatches tests.yml on main, and the last item toggles auto mode.
export const openRunMenu = async (
  ctx: ExtensionContext,
  start: (kind: Kind) => Promise<void>,
  auto: { on: () => Promise<boolean>; set: (on: boolean) => Promise<void> },
) => {
  const on = await auto.on().catch(() => false);
  const shown = items(on);
  const item = await ctx.ui.custom<Item | undefined>(
    (_ui, theme, _keybindings, done) => {
      const list = new SelectList(shown, shown.length, getSelectListTheme());
      list.onSelect = picked => done(picked.value as Item);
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
  if (item === undefined) { return; }
  if (item === "auto") {
    try {
      await auto.set(!on);
      ctx.ui.notify(`tf: auto mode ${on ? "off" : "on"}`, "info");
    } catch (error) {
      ctx.ui.notify(`tf: couldn't turn auto mode ${on ? "off" : "on"}: ${message(error)}`, "warning");
    }
    return;
  }
  try {
    await start(item);
    ctx.ui.notify(`tf: started a ${item} run on main`, "info");
  } catch (error) {
    ctx.ui.notify(`tf: couldn't start a ${item} run: ${message(error)}`, "warning");
  }
};
