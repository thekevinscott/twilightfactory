// One subagent's chat in a pane of its own, beside the chat (#2923). Its right border resizes it; collapsing it,
// or dragging that border nearly shut, hands the agent back to the list.

// Below this width, in pixels, a dragged border collapses the pane.
const SNAP = 64;

const element = (tag, className, textContent = '') => Object.assign(document.createElement(tag), { className, textContent });

export const openAgentPane = (name, onCollapse) => {
  const pane = element('section', 'agent-pane');
  pane.setAttribute('aria-label', name);
  const head = element('header', 'agent-pane-head');
  const collapse = element('button', 'agent-pane-collapse', '×');
  collapse.type = 'button';
  collapse.setAttribute('aria-label', `Collapse ${name}`);
  head.append(element('h2', '', name), collapse);
  const log = element('div', 'agent-pane-log');
  pane.append(head, log);
  const border = element('hr', 'agent-resize');
  border.setAttribute('aria-label', `Resize ${name}`);
  border.setAttribute('aria-orientation', 'vertical');
  document.querySelector('section.pane').before(pane, border);

  const close = () => {
    pane.remove();
    border.remove();
  };
  const fold = () => {
    close();
    onCollapse();
  };
  collapse.addEventListener('click', fold);

  const widthAt = x => x - pane.getBoundingClientRect().left;
  border.addEventListener('pointerdown', event => {
    event.preventDefault();
    border.setPointerCapture(event.pointerId);
    document.body.classList.add('chat-dragging');
  });
  border.addEventListener('pointermove', event => {
    if (border.hasPointerCapture(event.pointerId)) {
      pane.style.inlineSize = `${Math.max(0, widthAt(event.clientX))}px`;
    }
  });
  border.addEventListener('pointerup', event => {
    border.releasePointerCapture(event.pointerId);
    document.body.classList.remove('chat-dragging');
    if (widthAt(event.clientX) < SNAP) {
      fold();
    }
  });

  const show = turns => {
    const following = log.scrollHeight - log.scrollTop - log.clientHeight < 2;
    log.replaceChildren(...turns.map(turn => element('p', `message ${turn.role}`, turn.text)));
    if (following) {
      log.scrollTop = log.scrollHeight;
    }
  };

  return { show, close };
};
