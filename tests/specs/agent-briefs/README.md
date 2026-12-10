# agent-briefs

Specs that check what agents are told. Nobody answers an agent's question, so its brief has to carry Kevin's decisions: decide and flag, write the failing spec first, run specs with `tf test`, flag for Kevin in a review file. Most read a task through `tf prompt` against a running loop, or read an agent's `agent.json` and `system.md` under `agents/` as files.

- Issue and pull-request agents: the task prompts, the flag rules in AGENTS.md and tf's context doc (`context/`), and the red commit.
- The orchestrator: what the main session's chat is told about tf (`chat-context/`), and the reminder to check an agent report's premise.
- Scheduled agents: the review, refactor, tests-coverage, tests-flaky and tests-speed agents' schedules, labels and briefs. `complexity` holds pure units for .github/scripts/complexity.mjs, the measure the refactor agent works from.
- The QA agent: `qa-sample-repo` checks agents/qa/sample-repo, the seed for the sandbox repository tf runs on for QA, against what tf expects of a repository.
