// The chat is the Claude Code session that runs tf's mod (#2172). tf's loop streams its transcript, so turns typed
// there or sent from here show as the session takes them, and the page keeps no log of its own.
const COLLAPSED = 'tf-review-chat-collapsed';

export const mountChat = aside => {
  const toggle = aside.querySelector('[data-chat-toggle]');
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

  const collapse = collapsed => {
    document.body.classList.toggle('chat-collapsed', collapsed);
    aside.querySelector('.chat-body').hidden = collapsed;
    toggle.setAttribute('aria-label', collapsed ? 'Expand chat' : 'Collapse chat');
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.textContent = collapsed ? '›' : '‹';
    localStorage.setItem(COLLAPSED, collapsed ? '1' : '');
  };

  toggle.addEventListener('click', () => collapse(!document.body.classList.contains('chat-collapsed')));

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const message = box.value.trim();
    if (message === '') {
      return;
    }
    box.value = '';
    send.disabled = true;
    const answer = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message }),
    }).catch(() => undefined);
    failure = answer?.ok ? undefined : 'No Claude Code session runs tf here.';
    render();
    send.disabled = false;
  });

  box.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  collapse(localStorage.getItem(COLLAPSED) === '1');
  render();
};
