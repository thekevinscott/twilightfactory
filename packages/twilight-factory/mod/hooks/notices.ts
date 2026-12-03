import type { EngineInterface } from 'claude-code'

const unitOf = (repo: string) => `tf-run-${repo.replaceAll(/[^A-Za-z0-9]+/g, '-')}`

const eachLine = async (chunks: AsyncIterable<{ stream: string; text: string }>, onLine: (line: string) => void) => {
  let partial = ''
  for await (const { stream, text } of chunks) {
    if (stream !== 'stdout') { continue }
    const whole = (partial + text).split('\n')
    partial = whole.pop() ?? ''
    for (const line of whole) { onLine(line) }
  }
}

// A notice that names an issue or pull request belongs to its row, not the chat (notices.ts).
const chatNotice = (line: string) => /^notice: (?!#\d)(?<text>.+)$/.exec(line)?.groups?.text

// tf run prints main's state when it changes, and `changed:` when GitHub's open issue list does (#670).
const changed = (line: string) => /^(?:main|changed): /.test(line)

// tf run writes its notices to its unit's journal. Following from now on shows each once, as they come, with
// nothing kept. A line that says GitHub changed calls `onChange`; every line goes to `onLine` too.
export async function followNotices($: EngineInterface, repo: string, onChange: () => void, onLine: (line: string) => void = () => undefined) {
  const journal = $.process.spawn({ argv: ['journalctl', '--user', `--unit=${unitOf(repo)}`, '--follow', '--lines=0', '--output=cat'] })
  await eachLine(journal, line => {
    onLine(line)
    if (changed(line)) { onChange() }
    const notice = chatNotice(line)
    if (notice) { $.ui.log(`tf: ${notice}`) }
  })
}
