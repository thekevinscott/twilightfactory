import type { ElementTable, UiPressArgument } from 'claude-code'

import type { Answer, Approval, IssueDetail, Opened } from '../types'

// The draft's body opens with "Needs Kevin's approval: <what for>."; the rest is its summary, less the line linking
// the issue already open, so the pane's few rows go to the before/after.
const approvalLines = ({ body }: Approval) => body.trimStart().split('\n')
const approvalFor = (pr: Approval) => (approvalLines(pr)[0] ?? '').replace(/^[^:]*:?\s*/, '').replace(/\.$/, '')
const approvalSummary = (pr: Approval) =>
  approvalLines(pr)
    .slice(1)
    .filter(line => !/^(?:Fixes|Refs|Closes) #\d+\s*$/i.test(line))
    .join('\n')
    .trim()

const size = ({ files }: Approval) => {
  const plus = files.reduce((sum, file) => sum + file.additions, 0)
  const minus = files.reduce((sum, file) => sum + file.deletions, 0)
  return `${files.length} ${files.length === 1 ? 'file' : 'files'} · +${plus} −${minus}`
}

const needsYou = (pr: Approval) => [`Needs you: approve or reject PR #${pr.number}`, approvalFor(pr)].filter(Boolean).join(' · ')

// y and n ask, as in tf's own drilldown; the same key again answers.
const ANSWERS = {
  approve: { key: 'y', ask: 'Approve', effect: 'marks it ready, then auto-merge takes over', doing: 'Approving', done: 'Approved', after: 'it is ready, auto-merge takes over' },
  reject: { key: 'n', ask: 'Reject', effect: 'closes it with a comment', doing: 'Rejecting', done: 'Rejected', after: 'closed' },
} as const
const CANCEL = { key: 'c', label: 'cancel' }
const ALSO_WAITING = 'Also waiting on you:'

const asking = (action: Answer, pr: Approval) => `${ANSWERS[action].ask} PR #${pr.number}? ${ANSWERS[action].effect}. ${ANSWERS[action].key} again confirms.`

const lastLine = (stderr: string, exitCode: number) => stderr.trim().split('\n').at(-1) || `exit ${exitCode}`

// The buttons' keys are the answers, so one handler serves them all.
const approvalButtons = (ui: ElementTable, confirming: Answer | undefined, press: (e: UiPressArgument) => Promise<unknown>) => {
  const { Button } = ui
  if (confirming) {
    return [
      <Button key={`confirm-${confirming}`} plain={true} hotkey={ANSWERS[confirming].key} onPress={press}>{ANSWERS[confirming].ask}</Button>,
      <Button key="cancel" plain={true} hotkey={CANCEL.key} onPress={press}>{CANCEL.label}</Button>,
    ]
  }
  return (['approve', 'reject'] as const).map(action => (
    <Button key={action} plain={true} hotkey={ANSWERS[action].key} onPress={press}>{ANSWERS[action].ask}</Button>
  ))
}

// Under the issue's byline: what Kevin must do, the draft to approve with its summary and files, then the others.
export const approvalView = (ui: ElementTable, { approvals = [] }: IssueDetail, { confirming, answered }: Opened, press: (e: UiPressArgument) => Promise<unknown>) => {
  const { Box, Markdown, Text } = ui
  const said = answered ? <Text dimColor={true}>{answered}</Text> : null
  const [pr, ...others] = approvals
  if (!pr) { return said }
  const width = Math.max(...pr.files.map(file => file.name.length))
  const body = approvalSummary(pr)
  return (
    <Box flexDirection="column">
      {said}
      <Box flexDirection="row" gap={2}>
        <Text color="warning">{confirming ? asking(confirming, pr) : needsYou(pr)}</Text>
        {approvalButtons(ui, confirming, press)}
      </Box>
      <Text>
        <Text bold={true}>{`PR #${pr.number}`}</Text>
        {`  ${pr.title}  `}
        <Text dimColor={true}>{size(pr)}</Text>
      </Text>
      {pr.files.map(file => (
        <Text key={file.name}>
          {`  ${file.name.padEnd(width)}  `}
          <Text color="diffAdded">{`+${file.additions}`}</Text>
          <Text color="diffRemoved">{` −${file.deletions}`}</Text>
        </Text>
      ))}
      {others.length > 0 ? <Text dimColor={true}>{ALSO_WAITING}</Text> : null}
      {others.map(other => (
        <Text key={`#${other.number}`}>
          {`  PR #${other.number}  ${other.title}  `}
          <Text dimColor={true}>{size(other)}</Text>
        </Text>
      ))}
      {body ? <Markdown text={body} /> : null}
    </Box>
  )
}

type Set = (change: (last: Opened) => Opened) => Promise<unknown>
type Run = (argv: string[]) => Promise<{ exitCode: number; stderr: string }>
type Refusal = (action: Answer) => Promise<string | undefined>

export const approvalPress = (set: Set, run: Run, refusal: Refusal, number: number, detail: IssueDetail | undefined) => {
  // Kevin's answer goes through tf, which marks the draft ready or closes it with a comment.
  const answer = async (action: Answer, pr: Approval) => {
    const words = ANSWERS[action]
    await set(({ confirming: _, ...last }) => ({ ...last, answered: `${words.doing} PR #${pr.number}…` }))
    const refused = await refusal(action)
    if (refused) { return set(last => (last.number === number ? { ...last, answered: `PR #${pr.number}: ${refused}` } : last)) }
    const { exitCode, stderr } = await run([action, String(pr.number)])
    await set(last => {
      if (last.number !== number || !last.issue) { return last }
      if (exitCode !== 0) { return { ...last, answered: `PR #${pr.number}: ${lastLine(stderr, exitCode)}` } }
      const approvals = (last.issue.approvals ?? []).filter(other => other.number !== pr.number)
      return { ...last, issue: { ...last.issue, approvals }, answered: `${words.done} PR #${pr.number}: ${words.after}` }
    })
  }
  const press = async ({ element }: UiPressArgument) => {
    const [pr] = detail?.approvals ?? []
    if (!pr) { return }
    if (element === 'cancel') { return set(({ confirming: _, ...last }) => last) }
    if (element.startsWith('confirm-')) { return answer(element.slice('confirm-'.length) as Answer, pr) }
    return set(last => ({ ...last, confirming: element as Answer, answered: undefined }))
  }
  return press
}
