import { escapeHtml } from '/html.js';
import { countdown } from './countdown.js';
import { placeInLine } from './place-in-line.js';
import { agentLine } from './system-agent.js';
import { link, numbered, span } from './system-html.js';

// The system tab's train cards: each lane, its lineage, and the splits drawn inside the train they came from (#2941).

// Each spec a running train has failed so far, with its first message line (#2725).
const failure = ({ name, message }) => `<li>${span('name', name)}${message ? span('message', message) : ''}</li>`;

const failureList = failures => (failures?.length > 0 ? `<ul class="failures">${failures.map(failure).join('')}</ul>` : '');

const builtAt = at => (at ? span('built', new Date(at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })) : '');

// One build of a train's chain: its branch and pull request, when it was built, how its run ended and how long it took,
// and what it became.
const build = ({ branch, number, builtAt: at, members, result, run, minutes, became }) => {
  const parts = [branch ? span('branch', branch) : '', number ? span('pull', numbered(number)) : '', builtAt(at)];
  parts.push(run ? link(run.url, escapeHtml(`${result}, run ${run.id}`), 'result') : span('result', result));
  if (minutes !== undefined) {
    parts.push(span('minutes', `${minutes} min`));
  }
  if (members.length > 0) {
    parts.push(span('members', members.map(numbered).join(' ')));
  }
  if (became.length > 0) {
    parts.push(span('became', `became ${became.join(', ')}`));
  }
  return `<li>${parts.filter(Boolean).join(' ')}</li>`;
};

// The open lane each recorded build is now: the last build on its branch, so an older build of a rebuilt train isn't it.
const laneOfNode = (node, byBranch) => (node.branch && node.splits.every(({ branch }) => branch !== node.branch) ? byBranch.get(node.branch) : undefined);

// What the tree says about one build: the open lane's number, state and culprit when the build is that lane's.
const nodeFacts = (node, byBranch) => {
  const open = laneOfNode(node, byBranch);
  return {
    number: open?.number ?? node.number,
    result: node.result ?? open?.state,
    culprit: node.culprit ?? open?.riders.find(rider => rider.culprit)?.number,
  };
};

const dataOf = (branch, number) => [branch ? ` data-branch="${escapeHtml(branch)}"` : '', number ? ` data-pull="${number}"` : ''].join('');

const spanIf = (name, text) => (text ? span(name, text) : '');

// A train's whole lineage: each build, the splits under it, how each ended and its culprit (#2941).
const treeNode = byBranch => node => {
  const { number, result, culprit } = nodeFacts(node, byBranch);
  const parts = [
    spanIf('branch', node.branch),
    spanIf('pull', number && numbered(number)),
    spanIf('result', result),
    node.run ? link(node.run.url, escapeHtml(`run ${node.run.id}`), 'run') : '',
    spanIf('culprit', culprit && `culprit ${numbered(culprit)}`),
  ];
  const under = node.splits.length > 0 ? `<ol>${node.splits.map(treeNode(byBranch)).join('')}</ol>` : '';
  return `<li${dataOf(node.branch, number)}>${parts.filter(Boolean).join(' ')}${under}</li>`;
};

const treeOf = (tree, byBranch) => `<ol class="tree">${treeNode(byBranch)(tree)}</ol>`;

// Where a train came from, one line; opening it shows the chain from the first batch, who was left out (#2720), and
// the whole lineage (#2941).
const lineageOf = ({ origin, chain, leftOut, tree }, byBranch) => {
  const leftLine = ({ number, why }) => {
    const reason = span('why', `left out: ${why}`);
    return `<li>${span('pull', numbered(number))} ${reason}</li>`;
  };
  const left = leftOut.map(leftLine).join('');
  const rest = [
    `<ol class="chain">${chain.map(build).join('')}</ol>`,
    left ? `<ul class="left-out">${left}</ul>` : '',
    tree ? treeOf(tree, byBranch) : '',
  ].join('');
  return `<details class="lineage"><summary>${span('origin', origin)}</summary>${rest}</details>`;
};

// What a running train's run is doing, else how it ended (#2574).
// It links the running job, else the run (#2724), and counts down to when the run should end (#2952). The trains
// split from it draw inside it (#2941). One waiting for a runner shows its place in line (#3256).
const lane = (byBranch, nested, ridersOf) => {
  const draw = ({ branch, number, url, state, doing, runUrl, failures, due, riders, agent, lineage, place }) => {
    const shown = span('state', doing ?? state);
    const run = runUrl ? link(runUrl, shown, 'run') : `<span class="run">${shown}</span>`;
    const waits = place ? placeInLine({ ...place, label: 'trains waiting for a runner' }) : '';
    const clock = due ? countdown({ ...due, label: 'the run should end in' }) : '';
    const header = [link(url, escapeHtml(branch), 'branch'), span('pull', numbered(number)), run, clock, waits].filter(Boolean).join(' ');
    const body = failureList(failures) + ridersOf(riders, state);
    const from = lineage ? lineageOf(lineage, byBranch) : '';
    const inside = nested.get(number) ?? [];
    const splits = inside.length > 0 ? `<div class="splits">${inside.map(draw).join('')}</div>` : '';
    return `<section class="lane" data-branch="${escapeHtml(branch)}" data-pull="${number}" data-state="${escapeHtml(state)}"><header>${header}</header>${from}${agentLine(agent)}${body}${splits}</section>`;
  };
  return draw;
};

// A failed batch whose splits are still open: a card of its own around them, whose header names the batch and opens
// its lineage (#2941). Its train may be closed or testing a newer batch on the same pull request (#3509).
const family = (root, members, byBranch, draw) => {
  const { tree } = members[0].lineage;
  const parts = [
    root.branch ? span('branch', root.branch) : '',
    root.number ? span('pull', numbered(root.number)) : '',
    span('result', root.result),
    root.members.length > 0 ? span('members', root.members.map(numbered).join(' ')) : '',
  ];
  const summary = `<summary>${parts.filter(Boolean).join(' ')}</summary>`;
  const lineage = `<details class="lineage">${summary}${tree ? treeOf(tree, byBranch) : ''}</details>`;
  return `<section class="family" data-pull="${root.number}">${lineage}<div class="splits">${members.map(draw).join('')}</div></section>`;
};

// The failed batches a lane was split from, oldest first, by tf's lineage records (#2720). A split's pull request opens
// after its train's, so a lane never nests in itself.
const splitFrom = ({ number, lineage }) => (lineage?.chain ?? []).slice(0, -1).filter(each => each.result === 'failed' && each.number && each.number < number);

// Each lane drawn inside the nearest open train still on the batch it was split from, else in a card for the first
// batch it came from. A train pull request carries batch after batch, so its number alone doesn't place a split (#3509).
export const trainsOf = (lanes, ridersOf) => {
  const byBranch = new Map(lanes.map(each => [each.branch, each]));
  const byHead = new Map(lanes.map(each => [each.head, each]));
  const nested = new Map();
  const families = new Map();
  const top = [];
  for (const one of lanes) {
    const from = splitFrom(one);
    const host = from.toReversed().find(each => byHead.get(each.sha)?.number === each.number);
    const add = (map, key, value) => map.set(key, [...(map.get(key) ?? []), value]);
    if (host) {
      add(nested, host.number, one);
    } else if (from.length > 0) {
      const [root] = from;
      if (!families.has(root.sha)) {
        top.push({ root });
      }
      add(families, root.sha, one);
    } else {
      top.push({ one });
    }
  }
  const draw = lane(byBranch, nested, ridersOf);
  return top.map(({ one, root }) => (root ? family(root, families.get(root.sha), byBranch, draw) : draw(one))).join('');
};
