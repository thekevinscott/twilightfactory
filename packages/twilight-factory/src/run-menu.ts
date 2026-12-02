import { type ExtensionContext, getSelectListTheme } from "@earendil-works/pi-coding-agent";
import { SelectList, truncateToWidth } from "@earendil-works/pi-tui";
import type { Kind } from "twilight-gh";

type Choice = Kind | "auto";

const MENU_WIDTH = 24;

const toggle = async (ctx: ExtensionContext, on: boolean, set: (on: boolean) => Promise<void>) => {
  const next = on ? "off" : "on";
  try {
    await set(!on);
    ctx.ui.notify(`tf: auto agents ${next}`, "info");
  } catch (error) {
    ctx.ui.notify(`tf: couldn't turn auto agents ${next}: ${error instanceof Error ? error.message : String(error)}`, "warning");
  }
};

// The status row's menu: picking a kind dispatches tests.yml on main; the last item turns auto mode on or off (#306).
export const openRunMenu = async (
  ctx: ExtensionContext,
  start: (kind: Kind) => Promise<void>,
  auto: { on: () => Promise<boolean>; set: (on: boolean) => Promise<void> },
) => {
  const on = await auto.on().catch(() => false);
  const items: { value: Choice; label: string }[] = [
    { value: "plain", label: "plain run" },
    { value: "measured", label: "measured run" },
    { value: "auto", label: `auto agents: ${on ? "on" : "off"}` },
  ];
  const choice = await ctx.ui.custom<Choice | undefined>(
    (_ui, theme, _keybindings, done) => {
      const list = new SelectList(items, items.length, getSelectListTheme());
      list.onSelect = item => done(item.value as Choice);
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
  if (choice === "auto") {
    await toggle(ctx, on, auto.set);
    return;
  }
  try {
    await start(choice);
    ctx.ui.notify(`tf: started a ${choice} run on main`, "info");
  } catch (error) {
    ctx.ui.notify(`tf: couldn't start a ${choice} run: ${error instanceof Error ? error.message : String(error)}`, "warning");
  }
};
