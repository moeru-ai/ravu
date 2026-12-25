import type { ToolResultPartContent } from '@xsai/text'

import { Buffer } from 'node:buffer'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, expect, it, vi } from 'vitest'

import { bashBackend, cleanupAll, eventTexts, removeDirectory, sessionId, startShell } from './helpers'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='

afterEach(cleanupAll)

it('registers only the three tools', async () => {
  const harness = await startShell()
  expect(harness.plugin.tools?.().map(tool => tool.name)).toEqual(['exec_command', 'write_stdin', 'view_image'])
})

it('runs a short command in her workspace', async () => {
  const harness = await startShell()
  const result = await harness.call('exec_command', { cmd: 'printf hello' }) as string
  expect(result).toContain('hello')
  expect(result).toContain('[exit code: 0]')

  mkdirSync(join(harness.workspace, 'sub'))
  const inSub = await harness.call('exec_command', { cmd: 'pwd', workdir: 'sub' }) as string
  expect(inSub).toContain(join(harness.workspace, 'sub'))
})

it('writes stdin to a command and closes it, and refuses stdin under a tty', async () => {
  const harness = await startShell()
  const result = await harness.call('exec_command', {
    cmd: 'tr a-z A-Z',
    stdin: 'from stdin\n',
  }) as string
  expect(result).toContain('FROM STDIN')
  expect(result).toContain('[exit code: 0]')

  await expect(harness.call('exec_command', { cmd: 'cat', stdin: 'x', tty: true })).rejects.toThrow('cannot go with tty')
})

it('keeps the start and the end of long output, and never splits a character', async () => {
  const harness = await startShell()
  const long = await harness.call('exec_command', {
    cmd: 'printf START; head -c 1000 /dev/zero | tr "\\0" a; printf END',
    max_output_tokens: 10,
  }) as string
  expect(long).toMatch(/^STARTa+\n\[\d+ bytes omitted\]\na+END\n\[exit code: 0\]$/)

  const wide = await harness.call('exec_command', {
    cmd: 'for i in $(seq 100); do printf 一; done',
    max_output_tokens: 5,
  }) as string
  expect(wide).toContain('bytes omitted')
  expect(wide).not.toContain('\uFFFD')
})

it('keeps a long command running and reads it through write_stdin', async () => {
  const harness = await startShell()
  const started = await harness.call('exec_command', {
    cmd: 'printf \'ready\\n\'; read line; printf \'got:%s\\n\' "$line"; sleep 0.4; printf \'done\\n\'',
    yield_time_ms: 200,
  }) as string
  const id = sessionId(started)
  expect(started).toContain('ready')

  const wrote = await harness.call('write_stdin', {
    input: 'hello\n',
    session_id: id,
    yield_time_ms: 300,
  }) as string
  expect(wrote).toContain('got:hello')

  const ended = await harness.call('write_stdin', {
    input: '',
    session_id: id,
    yield_time_ms: 2000,
  }) as string
  expect(ended).toContain('done')
  expect(ended).toContain('[exit code: 0]')
})

it('commits session_end when a watched session ends', async () => {
  const harness = await startShell()
  const started = await harness.call('exec_command', {
    cmd: 'sleep 0.4; printf done',
    yield_time_ms: 100,
  }) as string
  const id = sessionId(started)
  await vi.waitFor(() => {
    expect(harness.entries).toHaveLength(1)
  }, { interval: 10, timeout: 10_000 })
  expect(harness.entries[0]).toMatchObject({
    data: {
      data: { exitCode: 0, sessionId: id },
      text: `[session ended] session=${id} exit=0: sleep 0.4; printf done\ndone`,
    },
    kind: 'event',
  })
})

it('redacts a secret from the session_end event', async () => {
  const harness = await startShell({
    env: { RAVU_TEST_WORKER_KEY: 'sk-worker-test' },
    secrets: ['sk-worker-test'],
  })
  const started = await harness.call('exec_command', {
    cmd: 'sleep 0.3; printf %s "$RAVU_TEST_WORKER_KEY"',
    yield_time_ms: 100,
  }) as string
  sessionId(started)
  await vi.waitFor(() => {
    expect(harness.entries).toHaveLength(1)
  }, { interval: 10, timeout: 10_000 })
  expect(eventTexts(harness.entries)[0]).toContain('[redacted]')
  expect(eventTexts(harness.entries)[0]).not.toContain('sk-worker-test')
})

it('commits nothing for a session that ends before exec_command returns', async () => {
  const harness = await startShell()
  const short = await harness.call('exec_command', { cmd: 'printf short' }) as string
  expect(short).toContain('[exit code: 0]')

  const started = await harness.call('exec_command', {
    cmd: 'sleep 0.3; printf done',
    yield_time_ms: 100,
  }) as string
  const id = sessionId(started)
  await vi.waitFor(() => {
    expect(harness.entries).toHaveLength(1)
  }, { interval: 10, timeout: 10_000 })
  expect(eventTexts(harness.entries)[0]).toContain(`session=${id}`)
})

it('commits nothing when write_stdin reads a session to its end', async () => {
  const harness = await startShell()
  const started = await harness.call('exec_command', {
    cmd: 'sleep 0.4; printf done',
    yield_time_ms: 100,
  }) as string
  const id = sessionId(started)
  const ended = await harness.call('write_stdin', {
    session_id: id,
    yield_time_ms: 2000,
  }) as string
  expect(ended).toContain('[exit code: 0]')

  const next = await harness.call('exec_command', {
    cmd: 'sleep 0.3; printf next',
    yield_time_ms: 100,
  }) as string
  const nextId = sessionId(next)
  await vi.waitFor(() => {
    expect(harness.entries).toHaveLength(1)
  }, { interval: 10, timeout: 10_000 })
  expect(eventTexts(harness.entries)[0]).toContain(`session=${nextId}`)
})

it('refuses a call that is not the shape its tool declares', async () => {
  const harness = await startShell()
  await expect(harness.call('exec_command', { cmd: '' })).rejects.toThrow()
  await expect(harness.call('write_stdin', { input: 'ls', session_id: 5 })).rejects.toThrow()
  await expect(harness.call('view_image', { path: '' })).rejects.toThrow()
})

it('runs an interactive program under a tty', async () => {
  const harness = await startShell()
  const started = await harness.call('exec_command', {
    cmd: 'printf \'ready\\n\'; read line; printf \'got:%s\\n\' "$line"',
    tty: true,
    yield_time_ms: 300,
  }) as string
  const id = sessionId(started)

  const wrote = await harness.call('write_stdin', {
    input: 'hello\n',
    session_id: id,
    yield_time_ms: 2000,
  }) as string
  expect(wrote).toContain('got:hello')
  expect(wrote).toContain('[exit code: 0]')
})

it('returns an image as image content and any other file as an attachment', async () => {
  const harness = await startShell()
  writeFileSync(join(harness.workspace, 'pixel.png'), Buffer.from(png, 'base64'))
  writeFileSync(join(harness.workspace, 'notes.txt'), 'not an image')

  const image = await harness.call('view_image', { path: 'pixel.png' }) as ToolResultPartContent[]
  expect(image).toHaveLength(2)
  const label = image[0]
  if (label?.type !== 'text')
    throw new Error('the image has no attachment label')
  expect(label.text).toMatch(/^attachment:[0-9a-f]{64}\.png$/)
  expect(image[1]).toEqual({ data: label.text, type: 'image' })

  const text = await harness.call('view_image', { path: 'notes.txt' }) as ToolResultPartContent[]
  expect(text).toHaveLength(1)
  expect(text[0]?.type === 'text'
    ? text[0].text
    : '').toMatch(/^\[attachment [0-9a-f]{64}\.txt: notes\.txt, text\/plain, 12\]$/)

  await expect(harness.call('view_image', { path: 'missing.png' })).rejects.toThrow('Cannot view missing.png')
  await expect(harness.call('view_image', { path: '/etc/passwd' })).rejects.toThrow('outside her workspace')

  symlinkSync('/etc/passwd', join(harness.workspace, 'link'))
  await expect(harness.call('view_image', { path: 'link' })).rejects.toThrow('outside her workspace')
})

it('keeps only the end of a very long output', async () => {
  const harness = await startShell()
  const result = await harness.call('exec_command', {
    cmd: 'head -c 3000000 /dev/zero | tr \'\\0\' x; printf tail',
    yield_time_ms: 20_000,
  }) as string
  expect(result.startsWith('[earlier output dropped]\n')).toBe(true)
  expect(result.length).toBeLessThan(1_100_000)
  expect(result).toContain('tail\n[exit code: 0]')
})

it('sets $ATTACHMENTS to the store', async () => {
  const harness = await startShell({
    env: { ATTACHMENTS: '/her/attachments' },
  })
  const result = await harness.call('exec_command', {
    cmd: 'printf \'%s\\n\' "$ATTACHMENTS"',
  }) as string
  expect(result).toContain('/her/attachments\n')
  expect(result).toContain('[exit code: 0]')
})

it('runs a command in exactly the environment its backend gives', async () => {
  process.env.RAVU_TEST_HOST_ONLY = 'host-only'
  try {
    const harness = await startShell({
      env: { RAVU_TEST_GIVEN: 'given' },
    })
    const result = await harness.call('exec_command', { cmd: 'printf %s "$RAVU_TEST_GIVEN-$RAVU_TEST_HOST_ONLY"' }) as string
    expect(result).toContain('given-')
    expect(result).not.toContain('host-only')
  }
  finally {
    delete process.env.RAVU_TEST_HOST_ONLY
  }
})

it('refuses a hardline command on a backend that can reach the host, and not inside a container', async () => {
  const local = await startShell()
  await expect(local.call('exec_command', { cmd: 'rm -rf /' })).rejects.toThrow()

  const contained = await startShell({
    backend: {
      contained: true,
      spawn: () => ({
        argv: ['bash', '-c', 'printf "ran in the container"'],
        env: { PATH: process.env.PATH ?? '' },
      }),
    },
  })
  expect(await contained.call('exec_command', { cmd: 'rm -rf /' })).toContain('ran in the container')
})

it('ends sessions when the plugin stops', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-shell-exit-'))
  const marker = join(directory, 'marker')
  const harness = await startShell()
  try {
    const started = await harness.call('exec_command', {
      cmd: `sleep 5; printf x > ${marker}`,
      yield_time_ms: 100,
    }) as string
    sessionId(started)
    await harness.stop()
    await Bun.sleep(500)
    expect(existsSync(marker)).toBe(false)
  }
  finally {
    removeDirectory(directory)
  }
})

it('sends what changed before a command and brings back what changed when it stops', async () => {
  const calls: string[] = []
  const harness = await startShell({
    backend: {
      ...bashBackend(),
      beforeCommand: () => {
        calls.push('before')
      },
      cleanup: () => {
        calls.push('cleanup')
      },
    },
  })

  await harness.call('exec_command', {
    cmd: 'echo hi',
    yield_time_ms: 5000,
  })
  expect(calls).toEqual(['before'])

  await harness.stop()
  expect(calls).toEqual(['before', 'cleanup'])
})
