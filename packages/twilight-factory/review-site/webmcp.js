// The site's actions and reads as WebMCP tools on navigator.modelContext, so an agent Kevin chats with can read the
// page and act on it for him (#3248). Each tool asks the /api endpoint its button uses, so it gets the same check and
// the same answer; the page tools click what Kevin would.

const NO_INPUT = { type: 'object', properties: {} };
const NUMBER = { type: 'integer', minimum: 1 };
const TABS = ['mod', 'review', 'files', 'trains', 'system'];

const answer = (body, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(body ?? null) }], isError });

const ask = async (method, where, init = {}) => {
  const reply = await fetch(where, { method, ...init }).catch(error => ({ ok: false, status: 0, json: async () => ({ error: error.message }) }));
  const body = await reply.json().catch(() => ({}));
  return reply.ok ? answer(body) : answer({ status: reply.status, ...body }, true);
};

const get = where => ask('GET', where);
const post = (where, init) => ask('POST', where, init);
const list = numbers => (numbers ?? []).map(Number).filter(Number.isInteger).join(',');

const openTab = name => {
  document.querySelector(`nav.pages a[data-tab="${name}"]`)?.click();
};

const READS = [
  {
    name: 'read_pane',
    description: "What the mod tab shows: main's status, the open issues and their pull requests, and the agents at work.",
    execute: () => get('/api/pane'),
  },
  {
    name: 'read_system',
    description: "What the trains and system tabs show: the train lanes and the pull requests on each, the machines' counts and states, and main's runs.",
    execute: () => get('/api/system'),
  },
  {
    name: 'read_analytics',
    description: 'What the system tab shows: throughput of issues and pull requests over time.',
    execute: () => get('/api/analytics'),
  },
  {
    name: 'list_review_flags',
    description: 'The review flags the review tab shows, each with its hash, level, comment, and whether it is reviewed or pending.',
    execute: () => get('/api/reviews'),
  },
  {
    name: 'read_issue',
    description: "One issue as the mod tab's issue view shows it: its state, pull requests, agent and the machines it is in.",
    inputSchema: { type: 'object', properties: { number: NUMBER }, required: ['number'] },
    execute: ({ number }) => get(`/api/issue?number=${Number(number)}`),
  },
  {
    name: 'read_settings',
    description: "tf's settings, as the gear's view lists them.",
    execute: () => get('/api/settings'),
  },
  {
    name: 'list_scheduled_agents',
    description: 'The scheduled agents, each with its next run, as the robot view lists them.',
    execute: () => get('/api/agents'),
  },
];

const PAGE = [
  {
    name: 'open_tab',
    description: 'Switches the page to a tab, so Kevin sees it.',
    inputSchema: { type: 'object', properties: { tab: { type: 'string', enum: TABS } }, required: ['tab'] },
    execute: ({ tab }) => {
      if (!TABS.includes(tab)) {
        return answer({ error: `no tab ${tab}` }, true);
      }
      openTab(tab);
      return answer({ tab });
    },
  },
  {
    name: 'open_issue',
    description: "Opens an issue's view on the mod tab, with the diagrams of the machines it and its pull requests are in.",
    inputSchema: { type: 'object', properties: { number: NUMBER }, required: ['number'] },
    execute: ({ number }) => {
      openTab('mod');
      globalThis.dispatchEvent(new CustomEvent('tf:open-issue', { detail: Number(number) }));
      return answer({ number: Number(number) });
    },
  },
  {
    name: 'show_review_flag',
    description: "Shows one review flag's card on the review tab.",
    inputSchema: { type: 'object', properties: { hash: { type: 'string' } }, required: ['hash'] },
    execute: ({ hash }) => {
      openTab('review');
      location.hash = `#${encodeURIComponent(hash)}`;
      return answer({ hash });
    },
  },
];

const WRITES = [
  {
    name: 'start_train',
    description: 'Starts a train now, as the trains tab\'s "Start a train now" does. Names the pull requests to put on it, or none for every one waiting.',
    inputSchema: { type: 'object', properties: { pullRequests: { type: 'array', items: NUMBER } } },
    execute: ({ pullRequests } = {}) => {
      const pulls = list(pullRequests);
      return post(pulls ? `/api/train/start?pulls=${pulls}` : '/api/train/start');
    },
  },
  {
    name: 'start_agent',
    description: 'Starts an agent on an issue, as the mod tab\'s "a" key does.',
    inputSchema: { type: 'object', properties: { number: NUMBER }, required: ['number'] },
    execute: ({ number }) => post(`/api/issues/${Number(number)}/start`),
  },
  {
    name: 'close_issue',
    description: 'Closes an issue and the pull requests named with it, as the mod tab\'s "x" key does.',
    inputSchema: { type: 'object', properties: { number: NUMBER, pullRequests: { type: 'array', items: NUMBER } }, required: ['number'] },
    execute: ({ number, pullRequests }) => {
      const pulls = list(pullRequests);
      const query = pulls ? `?pullRequests=${pulls}` : '';
      return post(`/api/issues/${Number(number)}/close${query}`);
    },
  },
  {
    name: 'mark_reviewed',
    description: 'Marks review flags reviewed, as a card\'s "Mark reviewed" does.',
    inputSchema: { type: 'object', properties: { hashes: { type: 'array', items: { type: 'string' }, minItems: 1 } }, required: ['hashes'] },
    execute: ({ hashes = [] }) =>
      hashes.length === 1
        ? post(`/api/reviews/${encodeURIComponent(hashes[0])}/reviewed`)
        : post(`/api/reviews/reviewed?hashes=${hashes.map(encodeURIComponent).join(',')}`),
  },
  {
    name: 'file_issue_from_flag',
    description: 'Files an issue from a review flag, led by what should change, and marks the flag reviewed, as a card\'s "File an issue" does.',
    inputSchema: { type: 'object', properties: { hash: { type: 'string' }, text: { type: 'string' } }, required: ['hash', 'text'] },
    execute: ({ hash, text }) =>
      post(`/api/reviews/${encodeURIComponent(hash)}/issue`, { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) }),
  },
  {
    name: 'release',
    description: "Releases a green commit on main, as the status row's release button does.",
    inputSchema: { type: 'object', properties: { sha: { type: 'string' } }, required: ['sha'] },
    execute: ({ sha }) => post(`/api/release?sha=${encodeURIComponent(sha)}`),
  },
  {
    name: 'start_main_run',
    description: "Starts a plain test run on main, as the status button's run menu does.",
    execute: () => post('/api/dispatch?kind=plain'),
  },
  {
    name: 'change_setting',
    description: "Sets one of tf's settings, as the gear's view does. The value is JSON, as tf set takes it.",
    inputSchema: { type: 'object', properties: { key: { type: 'string' }, value: {} }, required: ['key', 'value'] },
    execute: ({ key, value }) => post(`/api/settings?key=${encodeURIComponent(key)}&value=${encodeURIComponent(JSON.stringify(value))}`),
  },
  {
    name: 'run_scheduled_agent',
    description: 'Runs a scheduled agent now, as the robot view does.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    execute: ({ name }) => post(`/api/agents/run?name=${encodeURIComponent(name)}`),
  },
];

const READ_ONLY = new Set([...READS, ...PAGE].map(({ name }) => name));

export const webmcpTools = () =>
  [...READS, ...PAGE, ...WRITES].map(({ name, description, inputSchema = NO_INPUT, execute }) => ({
    name,
    description,
    inputSchema,
    annotations: { readOnlyHint: READ_ONLY.has(name) },
    execute: input => execute(input ?? {}),
  }));

// A browser with no WebMCP gets nothing, and the page works as before.
export const mountWebmcp = () => {
  const context = globalThis.navigator?.modelContext;
  if (!context) {
    return;
  }
  const tools = webmcpTools();
  if (typeof context.registerTool === 'function') {
    for (const tool of tools) {
      context.registerTool(tool);
    }
    return;
  }
  context.provideContext?.({ tools });
};
