import type { Register } from 'claude-code'

// The proxy answers no model request, so the agent keeps retrying its first and stays running.
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    $.clock.after(0, () => void $.agent.spawn({ prompt: 'Work on issue #91.', description: 'issue #91', cwd: `${e.cwd}/.worktrees/issue-91` }))
    return next(e)
  })
}
