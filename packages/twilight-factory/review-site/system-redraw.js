// The system tab's redraw, which keeps the "Start a train now" button in place across it.

const ASK = 'button.start-train';

const pathTo = (root, node) => {
  const path = [];
  for (let at = node; at && at !== root; at = at.parentNode) {
    path.unshift(at);
  }
  return path;
};

const takeAttributes = (element, from) => {
  for (const name of element.getAttributeNames()) {
    if (!from.hasAttribute(name)) {
      element.removeAttribute(name);
    }
  }
  for (const name of from.getAttributeNames()) {
    element.setAttribute(name, from.getAttribute(name));
  }
};

// Puts `node`'s siblings in place of its old ones, so `node` itself is never removed.
const swapSiblings = (node, other) => {
  while (node.previousSibling) {
    node.previousSibling.remove();
  }
  while (node.nextSibling) {
    node.nextSibling.remove();
  }
  const { parentNode: from } = other;
  while (from.firstChild !== other) {
    node.before(from.firstChild);
  }
  while (from.lastChild !== other) {
    node.after(from.lastChild);
  }
};

// A click is a press and a release; a redraw that removed the button between them lost it, and no train started
// (#3017). So the button and the elements around it stay, and only what sits beside them is replaced.
const keepAsk = (board, fresh) => {
  const button = board.querySelector(ASK);
  const next = fresh.querySelector(ASK);
  const kept = button && next ? pathTo(board, button) : [];
  const into = next ? pathTo(fresh, next) : [];
  if (kept.length === 0 || kept.length !== into.length || kept.some((node, depth) => node.tagName !== into[depth].tagName)) {
    return false;
  }
  for (const [depth, node] of kept.entries()) {
    swapSiblings(node, into[depth]);
    takeAttributes(node, into[depth]);
  }
  button.replaceChildren(...next.childNodes);
  return true;
};

// A redraw keeps the lanes scrolled where the reader left them, and each opened lineage open.
const CARDS = '.lane, .family';
const cardKey = card => `${card.className} ${card.dataset.branch ?? ''} ${card.dataset.pull}`;

export const redraw = (board, html) => {
  const scrolled = board.querySelector('.trains')?.scrollTop ?? 0;
  const opened = new Set([...board.querySelectorAll(CARDS)].filter(card => card.querySelector(':scope > details.lineage[open]')).map(cardKey));
  const fresh = document.createElement('template');
  fresh.innerHTML = html;
  if (!keepAsk(board, fresh.content)) {
    board.replaceChildren(fresh.content);
  }
  const trains = board.querySelector('.trains');
  if (trains) {
    trains.scrollTop = scrolled;
  }
  for (const card of board.querySelectorAll(CARDS)) {
    if (opened.has(cardKey(card))) {
      card.querySelector(':scope > details.lineage')?.setAttribute('open', '');
    }
  }
};
