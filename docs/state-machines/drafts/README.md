# Draft state machines (#760)

Kevin wants explicit state machines for an issue, an epic and each kind of agent, nested: an issue's WORKING state runs an agent machine. These are drafts to iterate on, built from what tf does today (`docs/state-machines/issue.md`, `epic-close.md`, `issue-agent.md`, `red-fixer.md`, `conflicts.md`). Each machine only decides; a separate executor does the work (name TBD).

Decided: one machine per kind of agent, not a generic one (#669). Replaces the idle-timer approach in #609.

- [Issue](issue.md)
- [Epic](epic.md)
- [Agent: issue agent](agent-issue.md)
- [Agent: red fixer](agent-red-fixer.md)
- [Agent: conflict resolver](agent-conflict-resolver.md)

## Open questions

- Name for the thing that listens to a machine and acts for it (closes the epic, starts the agent).
- Epic: key on PRs or on sub-issues.
- Does the issue machine own dispatch (UNCLAIMED → WORKING), or does auto mode stay outside it?
