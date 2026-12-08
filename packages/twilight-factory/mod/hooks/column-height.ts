// The popover takes no room in the column, so a short list still grows to hold it. The bar keeps to the pane's last row
// (#1013): docked, the column fills the pane, as flexGrow alone leaves it the list's height.
export function columnHeight(placement: string, bodyRows: number, popoverRows: number | undefined) {
  const tall = Math.max(placement === 'dock' ? bodyRows : 0, popoverRows === undefined ? 0 : 1 + popoverRows);
  return tall > 0 ? tall : undefined;
}
