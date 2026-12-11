import { escapeHtml } from '/html.js';
import { link, span } from './system-html.js';

// A circle's pull request card, after T3 Code's (#3381): what it is and where it stands, where it goes, how big it is
// and what it touches. It opens over the board while a circle is pointed at or focused, so the circles stay circles.

const SHOWN_FILES = 6;
const HIDE_AFTER_MS = 150;

const plus = count => span('plus', `+${count}`);
const minus = count => span('minus', `\u2212${count}`);
const lines = ({ additions, deletions }) => [plus(additions), minus(deletions)].join(' ');

const fileRow = file => `<li><code>${escapeHtml(file.path)}</code><span class="pull-card-lines">${lines(file)}</span></li>`;

const files = list => {
  const more = list.length - SHOWN_FILES;
  const rows = list.slice(0, SHOWN_FILES).map(fileRow).join('');
  const rest = more > 0 ? span('pull-card-more', `${more} more`) : '';
  return `<ul class="pull-card-files">${rows}</ul>${rest}`;
};

const commits = count => span('pull-card-commits', count === 1 ? '1 commit' : `${count} commits`);

const route = (branch, base = 'main') => span('pull-card-route', [branch, '\u2192', base].join(' '));

const sizeOf = size => (size ? `<span class="pull-card-size">${lines(size)}</span>` : '');

export const pullCard = ({ title, url, branch, base, size }, status) => {
  const top = `<div class="pull-card-top">${span('pull-card-title', title)}${status ? span('pull-card-status', status) : ''}</div>`;
  const where = branch ? `<p>${route(branch, base)}${sizeOf(size)}</p>` : '';
  const touched = size ? `<p>${commits(size.commits)}</p>${files(size.files)}` : '';
  const diff = link(`${url}/files`, 'View diff');
  const actions = `<p class="pull-card-actions">${diff}${link(url, 'Open pull request')}</p>`;
  return `<div class="pull-card" popover="manual">${top}${where}${touched}${actions}</div>`;
};

// Each card sits in the top layer, so a lane's clipping can't cut it, placed under its circle.
export const mountPullCards = board => {
  let hide;
  const cardOf = target => target?.closest?.('li.cell')?.querySelector(':scope > .pull-card');
  const show = card => {
    clearTimeout(hide);
    for (const open of board.querySelectorAll('.pull-card:popover-open')) {
      if (open !== card) {
        open.hidePopover();
      }
    }
    if (card.matches(':popover-open')) {
      return;
    }
    const box = card.parentElement.getBoundingClientRect();
    card.style.insetBlockStart = `${box.bottom + 4}px`;
    card.style.insetInlineStart = `${Math.max(8, Math.min(box.left, innerWidth - 336))}px`;
    card.showPopover();
  };
  const later = card => {
    clearTimeout(hide);
    hide = setTimeout(() => card.isConnected && card.matches(':popover-open') && card.hidePopover(), HIDE_AFTER_MS);
  };
  const enter = event => {
    const card = cardOf(event.target);
    if (card) {
      show(card);
    }
  };
  const leave = event => {
    const card = cardOf(event.target);
    if (card && cardOf(event.relatedTarget) !== card) {
      later(card);
    }
  };
  board.addEventListener('pointerover', enter);
  board.addEventListener('focusin', enter);
  board.addEventListener('pointerout', leave);
  board.addEventListener('focusout', leave);
  board.addEventListener('pointerdown', event => {
    if (!event.target.closest('.pull-card')) {
      for (const open of board.querySelectorAll('.pull-card:popover-open')) {
        open.hidePopover();
      }
    }
  });
};
