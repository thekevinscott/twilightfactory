# agent-lifecycle

Specs for when tf starts and stops an agent, so each issue and pull request gets one live agent and its work isn't lost. They cover claims and pickup, the mod's `a` key and the start requests tf's loop sends it, hung and quiet agents, worktrees, subagents, scheduled agents and their cron, and what an agent finds in its worktree when it starts.

Subfolders group one feature each. `agent-starts/` drives `tf run` under `tests/stand-in-agents.ts`, a stand-in for Claude Code and the mod. `tf-mod-*` specs start Claude Code with the mod, as [oversight](../oversight/README.md) describes. The rest run the `tf` CLI or its loop against a throwaway git repo and fixture GitHub answers.
