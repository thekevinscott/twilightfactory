import { atom, read, update } from 'claude-code';
import type { EngineInterface } from 'claude-code';

import { cliPath } from './format';
import { spawn } from './home';
import { eachLine } from './notices';
import { PANE, resize, session } from './pane';
import type { Review } from '../types';

// The review view, open or not, and the review site's URL once its server answers (#1208). The URL is all it shows (#1400).
const review = atom({ plugin: 'tf', key: 'review' } as const, { open: false, url: '' } as Review, { shape: 'review-1' });

// A server this checkout already runs answers at once, and the call that found it ends. Whatever ends it, as a mod
// reload killing it or another session's server going away, it runs again, so the URL shown keeps answering (#2766).
const AGAIN_MS = 5000;
let serving = false;
// Held here until the review opens, so the server starting with the session doesn't redraw the pane under the keys (#2766).
let servedUrl = '';

function serveReview($: EngineInterface) {
  const server = spawn($, { argv: ['node', cliPath($.plugin.root), 'review-server'], cwd: session.cwd });
  void eachLine(server, line => {
    if (!line.startsWith('http://')) {
      return;
    }
    servedUrl = line;
    void read($, review).then(shown => (shown.url === line || !shown.open ? undefined : update($, review, last => ({ ...last, url: line }))));
  })
    .catch(() => undefined)
    .then(() => $.clock.after(AGAIN_MS, () => serveReview($)));
}

// Once per mod load, from the session's start when the pane already shows a URL, so a reload serves it again.
// A session that never opened the review starts no server: one per session loaded CI enough to time out other specs.
export async function keepShownReviewServed($: EngineInterface) {
  if ((await read($, review)).url) {
    keepReviewServed($);
  }
}

function keepReviewServed($: EngineInterface) {
  if (serving) {
    return;
  }
  serving = true;
  serveReview($);
}

// The review view takes the pane over until back.
export async function openReview($: EngineInterface) {
  keepReviewServed($);
  await update($, review, last => ({ ...last, open: true, url: servedUrl || last.url }));
  await resize($);
  await $.ui.focus({ requestId: PANE, key: 'back' });
}

export function closeReview($: EngineInterface) {
  void update($, review, last => ({ ...last, open: false })).then(() => resize($));
}

export function copyReview($: EngineInterface, url: string) {
  if (!url) {
    return;
  }
  void $.ui.copy({ text: url }).then(({ isCopied }) => $.ui.toast(isCopied ? "tf: copied the review site's link" : "tf: couldn't copy the review site's link"));
}
