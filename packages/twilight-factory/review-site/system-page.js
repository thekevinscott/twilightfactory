import { mountCanvas, systemView } from '/system.js';

const main = document.querySelector('#system');
const canvas = mountCanvas(main);
// The loop answers from what it holds, so a poll sends nothing to GitHub.
const POLL_MS = 3000;

const show = text => canvas.replaceChildren(Object.assign(document.createElement('p'), { className: 'empty', textContent: text }));

const load = async () => {
  if (!main.isConnected) {
    return;
  }
  const answer = await fetch('/api/system');
  const body = await answer.json();
  if (!answer.ok) {
    throw new Error(body.error ?? `the system view answered ${answer.status}`);
  }
  canvas.innerHTML = systemView(body);
};

const poll = () =>
  load()
    .catch(error => show(error.message))
    .finally(() => setTimeout(poll, POLL_MS));
poll();
