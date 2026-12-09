// The chat is the Claude Code session that runs tf's mod (#2172). tf's loop streams its transcript, so turns typed
// there or sent from here show as the session takes them, and the page keeps no log of its own.
// The chat's width as a share of the window, or which side is shut (#2174).
const WIDTH = 'tf-review-chat-width';
// Kevin's snap points: the chat shuts below 5% of the window, the right side below 20%.
const CHAT_SNAP = 0.05;
const PANE_SNAP = 0.2;

// Undefined for a send that went through; else the error the server gave, or its status when it gave none.
const whyFailed = async answer => {
  if (answer.ok) {
    return;
  }
  const error = await answer
    .json()
    .then(body => body?.error)
    .catch(() => undefined);
  return typeof error === 'string' && error !== '' ? `${error[0].toUpperCase()}${error.slice(1)}.` : `Sending failed: HTTP ${answer.status}.`;
};

export const mountChat = aside => {
  const border = document.querySelector('[data-chat-resize]');
  const log = aside.querySelector('.chat-log');
  const form = aside.querySelector('form');
  const box = form.querySelector('textarea');
  const send = form.querySelector('button');
  let turns = new Map();
  let failure;

  const render = () => {
    const shown = [...turns.values()].sort((a, b) => a.at - b.at);
    const messages = failure ? [...shown, { role: 'error', text: failure }] : shown;
    log.replaceChildren(...messages.map(({ role, text }) => Object.assign(document.createElement('p'), { className: `message ${role}`, textContent: text })));
    log.scrollTop = log.scrollHeight;
  };

  const transcript = new EventSource('/api/chat/stream');
  transcript.addEventListener('reset', () => {
    turns = new Map();
    render();
  });
  transcript.addEventListener('turn', event => {
    const turn = JSON.parse(event.data);
    turns.set(turn.at, turn);
    render();
  });

  const size = width => {
    document.body.classList.toggle('chat-shut', width === 'shut');
    document.body.classList.toggle('pane-shut', width === 'full');
    const share = Number(width);
    if (width !== null && share > 0) {
      document.body.style.setProperty('--chat', `${share * 100}vw`);
    }
  };

  const at = x => {
    const share = x / document.documentElement.clientWidth;
    if (share < CHAT_SNAP) {
      return 'shut';
    }
    return 1 - share < PANE_SNAP ? 'full' : String(share);
  };

  border.addEventListener('pointerdown', event => {
    event.preventDefault();
    border.setPointerCapture(event.pointerId);
    document.body.classList.add('chat-dragging');
  });
  border.addEventListener('pointermove', event => {
    if (border.hasPointerCapture(event.pointerId)) {
      size(at(event.clientX));
    }
  });
  border.addEventListener('pointerup', event => {
    border.releasePointerCapture(event.pointerId);
    document.body.classList.remove('chat-dragging');
    const width = at(event.clientX);
    size(width);
    localStorage.setItem(WIDTH, width);
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const message = box.value.trim();
    if (message === '') {
      return;
    }
    box.value = '';
    send.disabled = true;
    failure = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message }),
    }).then(whyFailed, () => "The review site's server did not answer.");
    render();
    send.disabled = false;
  });

  box.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  size(localStorage.getItem(WIDTH));
  render();
};
