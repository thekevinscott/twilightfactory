import { mountAgents } from './chat-agents.js';
import { mountTurns } from './chat-turns.js';

// The chat is the Claude Code session that runs tf's mod (#2172). tf's loop streams its transcript, so turns typed
// there or sent from here show as the session takes them, and the page keeps no log of its own.
// The chat's width as a share of the window, or which side is shut (#2174).
const WIDTH = 'tf-review-chat-width';
// Kevin's snap points: the chat shuts below 5% of the window, the right side below 20%.
const CHAT_SNAP = 0.05;
const PANE_SNAP = 0.2;
const RETRY_MS = 1000;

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

// An image's MIME type and base64 bytes, as the loop's `/chat` takes it (#2579).
const readImage = file =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve({ name: file.name, type: file.type, data: String(reader.result).split(',')[1] ?? '' }));
    reader.addEventListener('error', () => reject(reader.error));
    reader.readAsDataURL(file);
  });

const imagesIn = transfer => [...(transfer?.files ?? [])].filter(file => file.type.startsWith('image/'));

export const mountChat = aside => {
  const border = document.querySelector('[data-chat-resize]');
  const log = aside.querySelector('.chat-log');
  const form = aside.querySelector('form');
  const box = form.querySelector('textarea');
  const send = form.querySelector('button');
  const attached = form.querySelector('.prompt-images');
  let images = [];
  // Reading a dropped file is async; a send waits for the reads under way.
  let reading = Promise.resolve();
  const turns = mountTurns(log);
  const agents = mountAgents(aside.querySelector('.chat-agents'));

  // A browser shuts an EventSource for good on the 503 the review server answers while tf's loop restarts (#2265).
  const follow = () => {
    const transcript = new EventSource('/api/chat/stream');
    transcript.addEventListener('reset', () => {
      turns.reset();
      agents.reset();
    });
    transcript.addEventListener('turn', event => turns.add(JSON.parse(event.data)));
    transcript.addEventListener('agents', event => agents.show(JSON.parse(event.data)));
    transcript.addEventListener('error', () => {
      if (transcript.readyState === EventSource.CLOSED) {
        setTimeout(follow, RETRY_MS);
      }
    });
  };
  follow();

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

  const showImages = () => {
    attached.hidden = images.length === 0;
    attached.textContent = images.map((image, index) => `[Image #${index + 1} ${image.name}]`).join(' ');
  };
  const attach = files => {
    const read = Promise.all(files.map(readImage)).catch(() => []);
    reading = Promise.all([reading, read]).then(async () => {
      images = [...images, ...(await read)];
      showImages();
    });
  };

  form.addEventListener('dragover', event => {
    if ([...(event.dataTransfer?.types ?? [])].includes('Files')) {
      event.preventDefault();
    }
  });
  form.addEventListener('drop', event => {
    const files = imagesIn(event.dataTransfer);
    if (files.length > 0) {
      event.preventDefault();
      attach(files);
    }
  });
  box.addEventListener('paste', event => {
    const files = imagesIn(event.clipboardData);
    if (files.length > 0) {
      event.preventDefault();
      attach(files);
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    await reading;
    const message = box.value.trim();
    if (message === '' && images.length === 0) {
      return;
    }
    const sending = images.map(({ type, data }) => ({ type, data }));
    box.value = '';
    images = [];
    showImages();
    send.disabled = true;
    const failure = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(sending.length > 0 ? { message, images: sending } : { message }),
    }).then(whyFailed, () => "The review site's server did not answer.");
    turns.fail(failure);
    send.disabled = false;
  });

  box.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  size(localStorage.getItem(WIDTH));
};
