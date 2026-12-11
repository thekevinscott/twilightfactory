import type { startClaude } from './claude-code.ts';

type Term = ReturnType<typeof startClaude>;

// Claude Code's question dialog drops answer keys read within a grace of the frame that draws it: 150 ms, or 600 ms when
// it comes back from behind the prompt or a field. Nothing on screen marks the grace's end, and it sits inside the engine,
// out of the mod's reach, so the spec waits it out once, with room for a late frame on a loaded runner (#3465).
const GRACE_MS = 1000;

// Answers a dialog already on screen with Enter, once, on the option its pointer starts on.
export const answerDialog = async (term: Term) => {
  await new Promise(resolve => {
    setTimeout(resolve, GRACE_MS);
  });
  term.write('\r');
};
