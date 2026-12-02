import type { Register } from 'claude-code'

const PANE = 'tf-spike'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    $.command.register({ name: 'tf-spike', description: 'Open the spike pane' })
    return next(e)
  })

  on('command.run', { command: 'tf-spike' }, async $ => {
    await $.ui.open({ id: PANE, title: 'tf spike', rows: 6 })
    return { text: 'spike pane opened' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        <Text>#541 drawn by the mod</Text>
      </Box>
    )
  })
}
