# agent starts

Specs for which agents tf starts and stops, seen from outside (#2377). Each runs `tf run` under `tests/stand-in-agents.ts`, a stand-in for Claude Code and tf's mod: it reads the agent requests the loop prints, fetches each task with `tf prompt`, and runs a plain process as the agent. A spec checks which agents started, with what task, and which were stopped.
