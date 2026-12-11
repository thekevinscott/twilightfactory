import { hideWhen } from '/html.js';
import { boardLoading, issueBoard, mountBoardDrag, redrawBoard, trainRiders } from '/pane-board.js';

const toggle = (name, layout) => `<button type="button" data-layout="${name}" aria-pressed="${layout === name}">${name}</button>`;

// The table and board toggles at the list's top right, and the board (#2689). Which one shows lives on screen alone.
// `paint` is true when the board took the list's place; `open` opens an issue. `tell` toasts what a drag on the board did.
export const mountLayouts = ({ list, put, changed, open, tell }) => {
  const layouts = Object.assign(document.createElement('div'), { className: 'pane-layouts' });
  const board = Object.assign(document.createElement('div'), { className: 'pane-board', hidden: true });
  board.setAttribute('aria-label', 'issue board');
  mountBoardDrag(board, tell);
  list.before(layouts);
  list.after(board);
  const riders = trainRiders(changed);
  let layout = 'table';
  return {
    // Writes only what changed, so a poll that brings nothing new leaves the pane alone (#2249).
    paint: (opened, issues, live, iceboxed = []) => {
      hideWhen(layouts, opened);
      put(layouts, toggle('table', layout) + toggle('board', layout));
      const boarded = !opened && layout === 'board';
      hideWhen(board, !boarded);
      hideWhen(list, boarded);
      if (!boarded) {
        put(board, '');
        return false;
      }
      put(list, '');
      const onTrains = riders();
      redrawBoard(board, onTrains ? issueBoard(issues, iceboxed, live, onTrains) : boardLoading(), put);
      return true;
    },
    // A press on a toggle or a card; true when it was one.
    click: target => {
      const picked = target.closest('[data-layout]');
      if (picked) {
        ({ layout } = picked.dataset);
        changed();
        return true;
      }
      const clicked = target.closest('[data-node]');
      if (clicked) {
        open(Number(clicked.dataset.node));
      }
      return clicked !== null;
    },
  };
};
