import type { EngineInterface } from 'claude-code';

import { clearBusy, markBusy } from './busy';
import { FAILED, runOk } from './failure';
import { cliPath } from './format';
import type { Release } from '../types';
import { refusal } from './session';

// Kevin confirms a release in a dialog; tf cuts it at the last green commit.
export async function cut($: EngineInterface, { due, sha, tag, since }: Release) {
  if (!(due && sha)) {
    $.ui.toast('tf: no release due');
    return;
  }
  const answer = await $.ui.ask(`${since}, up to the last green commit. Release ${sha.slice(0, 7)} as ${tag}?`, ['Release', 'Cancel']).catch(() => 'Cancel');
  if (answer !== 'Release') {
    return;
  }
  markBusy($, 'release');
  try {
    const refused = await refusal($, undefined, 'release');
    if (refused) {
      $.ui.toast(`tf: no release: ${FAILED[refused]}`);
      return;
    }
    const failure = await runOk($, ['node', cliPath($.plugin.root), 'release', sha]);
    const name = tag ?? sha.slice(0, 7);
    $.ui.toast(failure ? `tf: couldn't release ${name}: ${FAILED[failure]}` : `tf: released ${name}`);
  } finally {
    clearBusy($, 'release');
  }
}
