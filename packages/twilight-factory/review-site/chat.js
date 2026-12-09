// The chat lives in this browser alone, so it survives card changes and reloads without tf storing anything (#1628).
const LOG = 'tf-review-chat';
// The chat's width as a share of the window, or which side is shut (#2174).
const WIDTH = 'tf-review-chat-width';
// Kevin's snap points: the chat shuts below 5% of the window, the right side below 20%.
const CHAT_SNAP = 0.05;
const PANE_SNAP = 0.2;

const saved = () => {
  try {
    const { messages = [], session } = JSON.parse(localStorage.getItem(LOG) ?? '{}');
    return { messages, session };
  } catch {
    return { messages: [] };
  }
};

export const mountChat = (aside, openReview) => {
  const border = document.querySelector('[data-chat-resize]');
  const log = aside.querySelector('.chat-log');
  const form = aside.querySelector('form');
  const box = form.querySelector('textarea');
  const send = form.querySelector('button');
  let { messages, session } = saved();

  const render = () => {
    log.replaceChildren(...messages.map(({ role, text }) => Object.assign(document.createElement('p'), { className: `message ${role}`, textContent: text })));
    log.scrollTop = log.scrollHeight;
  };

  const add = message => {
    messages = [...messages, message];
    localStorage.setItem(LOG, JSON.stringify({ messages, session }));
    render();
  };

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
    const { value } = box;
    const message = value.trim();
    if (message === '') {
      return;
    }
    box.value = '';
    send.disabled = true;
    add({ role: 'user', text: message });
    const answer = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, session, review: openReview() }),
    }).catch(() => undefined);
    const body = answer?.ok ? await answer.json() : undefined;
    session = body?.session ?? session;
    add(body ? { role: 'assistant', text: body.reply } : { role: 'error', text: "Claude Code didn't answer." });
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
