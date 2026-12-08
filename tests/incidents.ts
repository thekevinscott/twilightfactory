// Each id is a `## <id>` entry on packages/docs/incidents.md, which describes the failure.
const page = 'https://github.com/thekevinscott/twilightfactory/blob/main/packages/docs/incidents.md';

export const incidents = {
  '2026-12-07-main-hung-on-first-go': '2026-12-07T16:51:00-05:00',
  '2026-12-08-fix-agent-not-restarted': '2026-12-08T00:48:00-05:00',
} as const;

export type IncidentId = keyof typeof incidents;

export interface Incident {
  id: IncidentId;
  observed: string;
  link: string;
}

// Test options for a spec written for an observed failure: test(name, incident('<id>'), fn).
// meta is typed as object, not vitest's TaskMeta: packages/gh's specs import this under their own copy of vitest.
export const incident = (id: IncidentId): { meta: object } => ({
  meta: { incident: { id, observed: incidents[id], link: `${page}#${id}` } satisfies Incident },
});
