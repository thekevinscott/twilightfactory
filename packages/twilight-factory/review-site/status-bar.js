import { statusRow } from '/mod-pane.js';

// The status row runs across the top of every tab (#2181). The review tab's mod pane draws it with its views, so on a
// page loaded first without that pane this polls tf's snapshot into the row until the pane takes it over.
export const mountStatusBar = ({ pollMs = 3000 } = {}) => {
  const cell = document.querySelector('.status-bar');
  if (!cell || document.querySelector('.mod-pane')) {
    return;
  }
  const load = async () => {
    const answer = await fetch('/api/pane').catch(() => undefined);
    const body = answer ? await answer.json().catch(() => undefined) : undefined;
    const state = body?.state;
    if (cell.dataset.pane === undefined) {
      cell.innerHTML = statusRow(answer?.ok && state && !state.error ? state : { issues: [], error: state?.error ?? body?.error ?? "tf isn't running" });
    }
  };
  const poll = () => {
    if (cell.dataset.pane === undefined) {
      load().finally(() => setTimeout(poll, pollMs));
    }
  };
  poll();
};
