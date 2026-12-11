// The chat's turns. The page holds the session's latest turns, pages back from the loop on scroll-up, and draws only
// the turns near the viewport, so it stays fast however far back it has read (#2220).

// A turn not drawn yet counts at this height, in pixels, until it is.
const ESTIMATE = 40;
// How far past the viewport, above and below, turns are drawn.
const OVERSCAN = 300;
// How close to the top a scroll asks the loop for the page before the oldest turn.
const NEAR_TOP = 400;
// Layout passes per draw: each measures the turns it drew and lays out again with their real heights.
const PASSES = 4;

const paragraph = (role, text) => Object.assign(document.createElement('p'), { className: `message ${role}`, textContent: text });

// The offset of each turn's slot in the column, and the column's height.
const slotsOf = (turns, heights, gap) => {
  const tops = [];
  let total = 0;
  for (const turn of turns) {
    tops.push(total);
    total += (heights.get(turn.at) ?? ESTIMATE) + gap;
  }
  return { tops, total };
};

// Which turns to draw for a viewport at `top`, `height` tall.
const windowOf = (tops, top, height) => {
  const first = Math.max(
    0,
    tops.findLastIndex(offset => offset <= top - OVERSCAN),
  );
  const end = tops.findIndex(offset => offset > top + height + OVERSCAN);
  return { first, last: end === -1 ? tops.length : end };
};

export const mountTurns = log => {
  const column = Object.assign(document.createElement('div'), { className: 'chat-turns' });
  const error = paragraph('error', '');
  // Oldest first, by where each starts in the transcript.
  let turns = [];
  let known = new Set();
  const heights = new Map();
  let drawn = new Map();
  let failure;
  // At the log's foot a new turn scrolls into view; elsewhere the turn at the top of the log stays put.
  let following = true;
  let anchor;
  let reachedStart = false;
  let loading = false;
  let generation = 0;
  log.replaceChildren(column);

  const slots = () => slotsOf(turns, heights, Number.parseFloat(getComputedStyle(column).rowGap) || 0);

  const remember = () => {
    following = log.scrollHeight - log.scrollTop - log.clientHeight < 2;
    const { tops } = slots();
    const index = tops.findLastIndex(offset => offset <= log.scrollTop);
    anchor = index === -1 ? undefined : { at: turns[index].at, offset: tops[index] - log.scrollTop };
  };

  const wantedTop = (tops, total) => {
    if (following) {
      return total - log.clientHeight;
    }
    const index = anchor === undefined ? -1 : turns.findIndex(turn => turn.at === anchor.at);
    return index === -1 ? log.scrollTop : tops[index] - anchor.offset;
  };

  const measure = () => {
    let changed = false;
    for (const [at, node] of drawn) {
      if (heights.get(at) !== node.offsetHeight) {
        heights.set(at, node.offsetHeight);
        changed = true;
      }
    }
    return changed;
  };

  const layout = () => {
    const { tops, total } = slots();
    const top = Math.max(0, Math.min(wantedTop(tops, total), total - log.clientHeight));
    const { first, last } = windowOf(tops, top, log.clientHeight);
    const shown = turns.slice(first, last);
    drawn = new Map(shown.map(turn => [turn.at, drawn.get(turn.at) ?? paragraph(turn.role, turn.text)]));
    column.style.paddingBlockStart = `${tops[first] ?? 0}px`;
    column.style.paddingBlockEnd = `${last < turns.length ? total - tops[last] : 0}px`;
    column.replaceChildren(...drawn.values());
    error.textContent = failure ?? '';
    if (failure) {
      log.append(error);
    } else {
      error.remove();
    }
    log.scrollTop = following ? log.scrollHeight : top;
  };

  const draw = () => {
    for (let pass = 0; pass < PASSES; pass += 1) {
      layout();
      if (!measure()) {
        break;
      }
    }
    remember();
  };

  let queued = false;
  const render = () => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        draw();
      });
    }
  };

  const add = list => {
    const fresh = list.filter(turn => !known.has(turn.at));
    for (const turn of fresh) {
      known.add(turn.at);
    }
    if (fresh.length > 0) {
      turns = [...turns, ...fresh].sort((a, b) => a.at - b.at);
    }
  };

  const loadEarlier = async () => {
    if (loading || reachedStart || turns.length === 0 || log.scrollTop > NEAR_TOP) {
      return;
    }
    loading = true;
    const asked = generation;
    const earlier = await fetch(`/api/chat/earlier?before=${turns[0].at}`)
      .then(answer => (answer.ok ? answer.json() : undefined))
      .catch(() => undefined);
    loading = false;
    if (asked !== generation || !Array.isArray(earlier?.turns)) {
      return;
    }
    reachedStart = earlier.turns.length === 0;
    add(earlier.turns);
    draw();
    void loadEarlier();
  };

  log.addEventListener('scroll', () => {
    remember();
    render();
    void loadEarlier();
  });

  let width = log.clientWidth;
  new ResizeObserver(() => {
    if (log.clientWidth !== width) {
      width = log.clientWidth;
      heights.clear();
    }
    render();
  }).observe(log);

  return {
    reset: () => {
      generation += 1;
      turns = [];
      known = new Set();
      heights.clear();
      drawn = new Map();
      following = true;
      anchor = undefined;
      reachedStart = false;
      render();
    },
    add: turn => {
      add([turn]);
      render();
    },
    fail: why => {
      failure = why;
      render();
    },
  };
};
