import { atom, read, update } from 'claude-code';
import type { EngineInterface } from 'claude-code';

import { cliPath } from './format';
import { spawn } from './home';
import { eachLine } from './notices';
import { PANE, resize, session } from './pane';
import type { Review } from '../types';

// The review view, open or not, and the review site's URL once its server answers (#1208). The URL is all it shows (#1400).
const review = atom({ plugin: 'tf', key: 'review' } as const, { open: false, url: '' } as Review, { shape: 'review-1' });

// The server lives while this loop reads it, so until the mod unloads. A server this checkout already runs answers
// at once, and the call that found it ends.
function serveReview($: EngineInterface) {
  const server = spawn($, { argv: ['node', cliPath($.plugin.root), 'review-server'], cwd: session.cwd });
  void eachLine(server, line => {
    if (!line.startsWith('http://')) {
      return;
    }
    void read($, review).then(shown => (shown.url === line ? undefined : update($, review, last => ({ ...last, url: line }))));
  }).catch(() => undefined);
}

// The review view takes the pane over until back.
export async function openReview($: EngineInterface) {
  serveReview($);
  await update($, review, last => ({ ...last, open: true }));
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
