import { describe, expect, it } from 'vitest'

import { localBackend } from '../src'

describe('the local backend', () => {
  it('runs a command with bash in the environment it is given, with her attachments', () => {
    const backend = localBackend({
      attachments: '/data/attachments',
      env: { HOME: '/home/owner', OPENAI_API_KEY: 'sk-openai-test' },
    })
    const { argv, env } = backend.spawn('ls', '/her/workspace', false)
    expect(argv).toEqual(['bash', '-c', 'ls'])
    expect(env).toMatchObject({
      ATTACHMENTS: '/data/attachments',
      HOME: '/home/owner',
      OPENAI_API_KEY: 'sk-openai-test',
      TERM: 'dumb',
    })
  })

  it('asks for a terminal only under a tty', () => {
    const backend = localBackend({ attachments: '/data/attachments', env: {} })
    expect(backend.spawn('ls', '/her/workspace', true).env.TERM).toBe('xterm-256color')
  })
})
