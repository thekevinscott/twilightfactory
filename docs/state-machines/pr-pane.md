# PR pane

What the pane pinned to the top of Pi shows: the status row, then one row per issue. It shows state; it decides nothing. Code: `packages/twilight-factory/src/pr-pane.ts` (`pullRequestPane`), `status-row.ts` (`label`, `flowing`), `issue-rows.ts` (`issueIcon`, `agentPhase`), `merged-fade.ts`; fed by the entities in `extension.ts` ([listeners.md](listeners.md)) and by the pull request events.

## Refreshes

Each cell is fed by its own machine, which reruns when one of its inputs changes ([listeners.md](listeners.md)). The issue rows rerun when the open issue list changes, polled every `watch_ms` (default 5 seconds; `TF_WATCH_MS` overrides it). An unchanged list answers 304, which costs no rate limit. The list holds open PRs too, so a new or updated issue or PR shows within seconds (#441). The status row follows the main machine, the review bar a `refresh_ms` timer.

Webhooks would avoid even the 304s, but none is registered: the `webhook forward` extension of the GitHub CLI needs repo admin and allows one forwarder per repo, and a relay such as smee needs a registered hook and a secret. `gh.subscriptions` takes a webhook's `ping` for when one is.

## Status row

Inputs, set by `pane.status`: the main state (or an error or pause line), `running` (the kind of the in-progress run on `main`), `fixing` (open red issues), and the fixer phase ([red-fixer.md](red-fixer.md)).

Checked in this order:

1. STOP, a run in progress: 🟢 flowing · tests running (plain or measured).
2. STOP, red issues open:
   - phase **question**: 🔴 stuck · fixer gave up on #N · waiting on Kevin.
   - no phase: 🔴 stuck · no fixer on #N · waiting for tf to start one.
   - otherwise: 🟠 fixing #N.
3. STOP: 🟢 flowing.
4. A line starting with ⏸ (rate limit): shown as is, with the reset time.
5. `…`: ⚪ checking. GO_PLAIN, GO_MEASURED: 🔵 tests due. FILE_ISSUE: 🟠 fixing. SIGN_IN: 🟡 sign in to GitHub.
6. Anything else (an error): 🔴 and the text, without a trailing URL.

The flowing band animates only in cases 1 and 3 (`flowing`). The stuck lines are bold in the error color.

The row's other cells: the agent cell (`fixer · <phase>`, only while the fixer has a phase and this tf started a fixer it can open), the review bar ([review.md](review.md)), a config warning, and the release button ([release.md](release.md)).

## Issue rows

Inputs: open and recently closed issues with their sub-issues and GitHub's close reason (`gh.paneIssues`), the issues an agent works on (`working`: the red issues while the fixer runs, the issues a running conflict resolver's PR closes, issues with a running issue agent), conflicted issues, the issues any open PR closes (draft or not) and those a draft waiting on Kevin's approval closes (from [conflicts.md](conflicts.md)), fixer phases per red issue, and notices.

Icon: one per state of the issue's own machine ([issue.md](issue.md)), first match wins (#439, #463):

1. ✅ MERGED: closed as completed (merged, or done); 🚫 CLOSED: closed as not planned.
2. 🙋 NEEDS_KEVIN: tf asked him about the fixer (phase `question`), or a draft PR that closes it waits on his approval.
3. 🟡 WORKING: an agent works on it.
4. ⚔️ CONFLICTED: open and its PR conflicts.
5. 📝 PR: open, and an open PR closes it, draft or ready.
6. ○ UNCLAIMED: open, no agent, no PR. A dim open circle padded to emoji width: most rows are unclaimed, so their icon stays quiet (#499).

Phase text after the title: the fixer's phase for a red issue, except `fixing`, else none. 🟡 already says an agent is at work, so no agent shows `fixing` there (#454).

An open epic whose sub-issues are all closed is closed by tf in the same rerun ([epic-close.md](epic-close.md)).

Notices: the latest notice tf attached to the issue or to a PR that closes it ([pull-request-events.md](pull-request-events.md)).

## Merged fade

An issue that leaves the list stays as a purple ✅ row at full colour for 2.5 seconds (`TF_FADE_HOLD_MS`), then fades over 4 seconds (`TF_FADE_MS`) and goes. While the pane has focus and the row is selected, its hold and fade restart and it stays at full purple. An issue that comes back stops fading.

## Selection

Screen-only state: the selection (status cells, then issue numbers), expanded epics, the dragged pane height. Up from an empty input box takes focus; Down off the bottom row, Esc, or any other key hands it back.
