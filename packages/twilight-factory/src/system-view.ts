import * as gh from 'twilight-gh';
import { branchIssue } from './agent-worktree.js';
import { type Input, readState } from './current-state.js';
import { fixTrainState } from './fix-train.js';
import { fixTrainInput } from './fix-train-input.js';
import { comments } from './pull-request-comments.js';
import { mainLabel, type Tone } from './main-label.js';
import { leftOutHeads } from './train.js';
import { type TrainRow, trainRows } from './train-lineage.js';
import { hasRef, isFeeder, isTrain, membersOf, TRAIN_BRANCH } from './train-refs.js';
import { regularTrainPulls } from './train-suspects.js';

// The review site's system tab (#1926): each open train pull request as a lane of its riders, and every other open
// pull request apart with why. Read with the loop's held client and git's refs as the train tick last fetched them.

type GitHub = ReturnType<typeof gh.client>;

const STATES = { none: 'not started', running: 'testing', passed: 'passed', failed: 'failed', cancelled: 'cancelled' } as const;

export interface SystemCell {
  number: number;
  title: string;
  url: string;
  issue?: { number: number; url: string };
  culprit?: true;
  reason?: string;
}

export interface SystemLane {
  branch: string;
  number: number;
  url: string;
  state: (typeof STATES)[keyof typeof STATES];
  // What a running run is doing now, with how long since it started (#2574).
  doing?: string;
  // Its running job on GitHub Actions, else its run (#2724).
  runUrl?: string;
  riders: SystemCell[];
  lineage?: SystemLineage;
}

// One build in a train's chain, oldest first, ending with the lane's own (#2720).
export interface SystemBuild {
  branch?: string;
  number?: number;
  kind?: string;
  builtAt?: string;
  members: number[];
  result: string;
  run?: { id: number; url: string };
  // The branches built from it: its halves, its rebuild, its held culprit.
  became: string[];
}

export interface SystemLineage {
  origin: string;
  chain: SystemBuild[];
  leftOut: { number: number; why: string }[];
}

export interface SystemMain {
  label: string;
  tone?: Tone;
}

// Main's state as the pane shows it (#2408); a failed read leaves the card without one.
const mainState = (github: GitHub, repo: string, main: Input | undefined): Promise<SystemMain | undefined> =>
  readState(github, repo, main).then(
    ({ run: _run, ...state }) => mainLabel(state),
    () => undefined,
  );

const elapsed = (since: string | undefined, now: number) => {
  const minutes = since ? Math.max(0, Math.floor((now - Date.parse(since)) / 60_000)) : Number.NaN;
  if (Number.isNaN(minutes)) {
    return '';
  }
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
};

// The step names are train-tests.yml's; any other step before them is setup.
const stepDoing = (step: string, progress: gh.TestsProgress | undefined) => {
  if (step === 'Specs') {
    return progress ? `running specs, ${progress.done} of ${progress.total}` : 'running specs';
  }
  if (step === 'Timing budgets') {
    return 'running timing budgets';
  }
  return step.startsWith('Post ') || step === 'Complete job' ? 'finishing' : 'setting up';
};

// From gh's train watch, so the tab sends no read of its own (#2595).
const doing = (run: gh.Run, activity: gh.TrainRun | undefined): { doing: string; runUrl: string } => {
  const { jobs = [], progress } = activity ?? {};
  const job = jobs.find(({ status }) => status === 'in_progress');
  const step = job?.steps.find(({ status }) => status === 'in_progress')?.name;
  let now = 'running';
  if (gh.waitingForRunner(run) || (!job && jobs.some(({ status }) => gh.waitingForRunner({ status })))) {
    now = 'waiting for a runner';
  } else if (step) {
    now = stepDoing(step, progress);
  } else if (progress) {
    now = `running specs, ${progress.done} of ${progress.total}`;
  }
  const since = elapsed(run.startedAt ?? run.createdAt, Date.now());
  return { doing: since ? `${now}, ${since}` : now, runUrl: job?.url || run.url };
};

// A running run's step and its job, else the run that ended, when there is one.
const runActivity = (found: gh.Run | null, run: keyof typeof STATES, trainRun: (runId: number) => gh.TrainRun | undefined) => {
  if (!found) {
    return {};
  }
  return run === 'running' ? doing(found, trainRun(found.id)) : { runUrl: found.url };
};

const runUrl = (pullUrl: string, id: number) => pullUrl.replace(/\/pull\/\d+$/, `/actions/runs/${id}`);

// Where the first build of a chain came from, in one line.
const originOf = (first: TrainRow) => {
  if (first.trigger === 'split' || first.trigger === 'hold') {
    const from = first.parentPullRequest === null ? 'a failed train' : `#${first.parentPullRequest}`;
    return first.parentRun === null ? `split from ${from}` : `split from ${from} (run ${first.parentRun}, failed)`;
  }
  if (first.trigger === 'next') {
    return first.beside === null ? 'started while another train was testing' : `started beside #${first.beside}`;
  }
  if (first.trigger === 'fork') {
    return `fork of #${first.members[0] ?? ''}`;
  }
  return 'started fresh from main';
};

// The lane's build and the ones it came from, read from tf's lineage records; none when tf didn't record the build.
const lineageOf = (rows: TrainRow[], open: gh.OpenPull, state: string): SystemLineage | undefined => {
  const own = rows.find(({ sha, branch }) => sha === open.headSha && branch === open.head);
  if (!own) {
    return undefined;
  }
  const became = (sha: string) => rows.filter(row => row.parentSha === sha && row.sha !== sha).map(({ branch }) => branch);
  const build = (row: TrainRow, result: string, after?: TrainRow): SystemBuild => ({
    branch: row.branch,
    ...(row.pullRequest === null ? {} : { number: row.pullRequest }),
    kind: row.kind,
    ...(row.builtAt ? { builtAt: row.builtAt } : {}),
    members: row.members,
    result,
    ...(after?.parentRun ? { run: { id: after.parentRun, url: runUrl(open.url, after.parentRun) } } : {}),
    became: became(row.sha),
  });
  const chain: SystemBuild[] = [{ ...build(own, state), number: open.number }];
  let first = own;
  let child = own;
  const seen = new Set([own.sha]);
  while (child.parentSha && !seen.has(child.parentSha)) {
    const { parentSha } = child;
    seen.add(parentSha);
    const result = child.trigger === 'rebuild' ? 'rebuilt' : 'failed';
    const parent = rows.find(row => row.sha === parentSha && row.trigger !== 'hold');
    if (!parent) {
      chain.unshift({
        ...(child.parentPullRequest === null ? {} : { number: child.parentPullRequest }),
        members: [],
        result,
        ...(child.parentRun ? { run: { id: child.parentRun, url: runUrl(open.url, child.parentRun) } } : {}),
        became: became(parentSha),
      });
      break;
    }
    chain.unshift(build(parent, result, child));
    if (child.trigger === 'rebuild') {
      first = parent;
    }
    child = parent;
  }
  return {
    origin: originOf(first),
    chain,
    leftOut: own.leftOut.map(({ number, why }) => ({ number, why })),
  };
};

// The regular train first, then the others by pull request.
const laneOrder = ({ head, number }: gh.OpenPull) => (head === TRAIN_BRANCH ? -1 : number);

export const systemView = async (
  cwd: string,
  github: GitHub,
  repo: string,
  main?: Input,
  held: GitHub = github,
  trainRun: (runId: number) => gh.TrainRun | undefined = () => undefined,
): Promise<{ lanes: SystemLane[]; apart: SystemCell[]; main?: SystemMain }> => {
  const health = mainState(github, repo, main);
  const listed = await gh.openPulls(github, repo);
  // In GitHub's order, as tf's state read asks, so the held client answers it.
  const details = new Map(
    (
      await gh
        .pullRequestDetails(
          github,
          repo,
          listed.map(({ number }) => number),
        )
        .catch(() => [])
    ).map(detail => [detail.number, detail]),
  );
  const pulls = listed.toSorted((a, b) => a.number - b.number);
  // Its issue by tf's issue-<N> branch (#701), else the first one it closes (#2213).
  const issueOf = (pull: gh.OpenPull) => {
    const number = branchIssue(pull.head) ?? details.get(pull.number)?.closes[0];
    return number ? { issue: { number, url: pull.url.replace(/\/pull\/\d+$/, `/issues/${number}`) } } : {};
  };
  const cell = (pull: gh.OpenPull, more: Pick<SystemCell, 'culprit' | 'reason'> = {}): SystemCell => ({
    number: pull.number,
    title: details.get(pull.number)?.title ?? '',
    url: pull.url,
    ...issueOf(pull),
    ...more,
  });
  const feeders = pulls.filter(isFeeder);
  const trains = pulls.filter(isTrain).toSorted((a, b) => laneOrder(a) - laneOrder(b));
  const riding = new Set<number>();
  const lanes: SystemLane[] = [];
  const rows = await trainRows(cwd).catch(() => []);
  for (const open of trains) {
    const ref = `refs/remotes/origin/${open.head}`;
    const members = (await hasRef(cwd, ref)) ? await membersOf(cwd, ref, feeders) : [];
    // Comments only as the train tick last read them, so a poll sends none (#2634).
    const answers = (_: GitHub, at: string, number: number) => comments(held, at, number).catch(() => []);
    const { input, run: found } = await fixTrainInput(cwd, github, repo, ref, members, open.headSha, undefined, false, answers).catch(() => ({
      input: { pulls: members, current: true, run: 'none' as const, answered: false },
      run: null,
    }));
    const { run } = input;
    const culprit = members.length === 1 && fixTrainState(input) === 'CULPRIT';
    for (const number of members) {
      riding.add(number);
    }
    const lineage = lineageOf(rows, open, STATES[run]);
    lanes.push({
      branch: open.head,
      number: open.number,
      url: open.url,
      state: STATES[run],
      ...runActivity(found, run, trainRun),
      riders: feeders.filter(({ number }) => members.includes(number)).map(pull => cell(pull, culprit ? { culprit: true } : {})),
      ...(lineage ? { lineage } : {}),
    });
  }
  const trainPull = trains.find(({ head }) => head === TRAIN_BRANCH);
  const leftOut = new Set(leftOutHeads((trainPull && details.get(trainPull.number)?.body) ?? ''));
  // A fix train's left-outs show nowhere on GitHub (#2270), so the lineage records name them (#2720).
  const leftOfLane = new Map(
    trains.flatMap(open =>
      rows
        .filter(({ sha, branch }) => sha === open.headSha && branch === open.head)
        .flatMap(row => row.leftOut.map(left => [left.head, `left out of ${open.head}: ${left.why}`] as const)),
    ),
  );
  const regular = new Set(
    await regularTrainPulls(
      cwd,
      feeders.map(({ number, headSha }) => ({ number, head: headSha })),
    ).catch(() => feeders.map(({ number }) => number)),
  );
  const reason = (pull: gh.OpenPull) => {
    if (pull.draft) {
      return 'a draft';
    }
    if (pull.base !== 'main') {
      return `into ${pull.base}`;
    }
    if (details.get(pull.number)?.conflicted) {
      return 'conflicts with main';
    }
    if (leftOut.has(pull.headSha)) {
      return 'left out of the last build';
    }
    const left = leftOfLane.get(pull.headSha);
    if (left) {
      return left;
    }
    if (!regular.has(pull.number)) {
      return 'held off the train';
    }
    return 'waiting for the next train';
  };
  const apart = pulls.filter(pull => !(isTrain(pull) || riding.has(pull.number))).map(pull => cell(pull, { reason: reason(pull) }));
  const shown = await health;
  return { lanes, apart, ...(shown ? { main: shown } : {}) };
};
