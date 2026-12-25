import type { SetupContext } from '@ravu/setup'

import process from 'node:process'

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'

import { select } from '@clack/prompts'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { check, step } from '../src/setup/browser'
import { addSkills } from '../src/skills'

vi.mock('../src/skills', () => ({
  addSkills: vi.fn(async () => ['agent-browser']),
}))

vi.mock('@clack/prompts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clack/prompts')>()
  return {
    ...actual,
    select: vi.fn(async (options: { initialValue?: unknown }) => options.initialValue),
  }
})

const roots: string[] = []

const makeRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'ravu-browser-'))
  roots.push(root)
  mkdirSync(join(root, 'bin'), { recursive: true })
  return root
}

const writeProgram = (path: string, contents: string): void => {
  writeFileSync(path, contents)
  chmodSync(path, 0o755)
}

const makeContext = (root: string, answers: string[]): { context: SetupContext, output: string[] } => {
  const output: string[] = []
  return {
    context: {
      ask: async <T>() => answers.shift() as T,
      askSecret: async () => {
        throw new Error('The browser step asks for no secret.')
      },
      config: {
        environment: {},
        options: () => ({}),
        set: () => {},
        setEnabled: () => {},
        setOptions: () => {},
        setSecret: () => {},
      },
      connect: async () => {
        throw new Error('The browser step connects nothing.')
      },
      flags: {},
      force: false,
      home: {
        config: join(root, 'config'),
        data: join(root, 'data'),
        fromEnv: false,
      },
      terminal: {
        output: new Writable({
          write: (chunk, _encoding, callback) => {
            output.push(String(chunk))
            callback()
          },
        }),
      },
      withSpinner: async (_message, work) => work(() => {}),
    },
    output,
  }
}

const writeSkill = (root: string): void => {
  const directory = join(root, 'config', '.agents', 'skills', 'agent-browser')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'SKILL.md'), '---\nname: agent-browser\ndescription: Browser automation.\n---\n')
}

const withBin = async (root: string, work: () => Promise<void>): Promise<void> => {
  const saved = process.env.PATH
  process.env.PATH = join(root, 'bin')
  try {
    await work()
  }
  finally {
    process.env.PATH = saved
  }
}

const browserConfig = (root: string): unknown =>
  JSON.parse(readFileSync(join(root, 'config', 'agent-browser.json'), 'utf8'))

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { force: true, recursive: true })
  vi.mocked(addSkills).mockClear()
  vi.mocked(select).mockClear()
})

describe('the browser setup step', () => {
  it('installs agent-browser, teaches her with the upstream skill and gives her her own profile', async () => {
    const root = makeRoot()
    const log = join(root, 'npm.log')
    const installed = join(root, 'bin', 'agent-browser')
    writeProgram(join(root, 'bin', 'npm'), `#!${process.execPath}\nconst { appendFileSync, chmodSync, writeFileSync } = require('node:fs')\nappendFileSync(${JSON.stringify(log)}, \`\${Bun.argv.slice(2).join(' ')}\\n\`)\nwriteFileSync(${JSON.stringify(installed)}, '#!/bin/sh\\necho \"$@\" >> ${join(root, 'agent-browser.log')}\\n')\nchmodSync(${JSON.stringify(installed)}, 0o755)\n`)
    const { context } = makeContext(root, ['profile'])

    await withBin(root, async () => step(context))

    expect(readFileSync(log, 'utf8')).toBe('install -g agent-browser\n')
    expect(readFileSync(join(root, 'agent-browser.log'), 'utf8')).toBe('install\n')
    expect(existsSync(installed)).toBe(true)
    expect(browserConfig(root)).toEqual({
      headed: true,
      profile: join(root, 'data', 'browser', 'profile'),
    })
    expect(existsSync(join(root, 'data', 'browser', 'profile'))).toBe(true)
    expect(addSkills).toHaveBeenCalledWith(join(root, 'config'), 'vercel-labs/agent-browser', 'skill', ['agent-browser'])
  })

  it('copies a named Chrome profile and says plainly what that lets her reach', async () => {
    const root = makeRoot()
    writeProgram(join(root, 'bin', 'agent-browser'), 'exit 0')
    writeSkill(root)
    const { context, output } = makeContext(root, ['chrome', 'Work'])

    await withBin(root, async () => step(context))

    expect(browserConfig(root)).toEqual({ profile: 'Work' })
    expect(output.join('')).toContain('Every page she opens can use your logins.')
    expect(output.join('')).toContain('Close Chrome before she launches it on Windows.')
    expect(addSkills).not.toHaveBeenCalled()
  })

  it('writes an empty config and installs nothing when the owner wants no browser', async () => {
    const root = makeRoot()
    const { context } = makeContext(root, ['none'])

    await withBin(root, async () => step(context))

    expect(browserConfig(root)).toEqual({})
    expect(addSkills).not.toHaveBeenCalled()
    await withBin(root, async () => {
      expect(await check(context.home)).toEqual({ detail: 'no browser', status: 'pass' })
    })
  })

  it('defaults to no browser even when npm is available', async () => {
    const root = makeRoot()
    writeProgram(join(root, 'bin', 'npm'), '#!/bin/sh\nexit 0\n')
    const { context } = makeContext(root, ['none'])

    await withBin(root, async () => step(context))

    expect(vi.mocked(select)).toHaveBeenCalledWith(expect.objectContaining({ initialValue: 'none' }))
  })

  it('warns and skips browser setup when npm install fails', async () => {
    const root = makeRoot()
    writeProgram(join(root, 'bin', 'npm'), '#!/bin/sh\necho "EACCES permission denied" >&2\nexit 1\n')
    const { context, output } = makeContext(root, ['profile'])

    await withBin(root, async () => step(context))

    expect(output.join('')).toContain('Could not install agent-browser')
    expect(output.join('')).toContain('EACCES permission denied')
    expect(browserConfig(root)).toEqual({})
    expect(addSkills).not.toHaveBeenCalled()
  })

  it('explains how to install agent-browser instead of failing to run npm', async () => {
    const root = makeRoot()
    const { context } = makeContext(root, ['profile'])

    await withBin(root, async () => {
      await expect(step(context)).rejects.toThrow('Install Node.js with npm, or choose no browser')
    })
  })

  it('writes a CDP address and nothing else', async () => {
    const root = makeRoot()
    writeProgram(join(root, 'bin', 'agent-browser'), 'exit 0')
    writeSkill(root)
    const { context } = makeContext(root, ['cdp', 'ws://127.0.0.1:9222'])

    await withBin(root, async () => step(context))

    expect(browserConfig(root)).toEqual({ cdp: 'ws://127.0.0.1:9222' })
  })
})

describe('the browser setup check', () => {
  it('fails until agent-browser is installed', async () => {
    const root = makeRoot()
    writeSkill(root)
    writeFileSync(join(root, 'config', 'agent-browser.json'), JSON.stringify({ cdp: 'ws://127.0.0.1:9222' }))
    const { context } = makeContext(root, [])

    await withBin(root, async () => {
      expect(await check(context.home)).toEqual({
        detail: 'agent-browser is not installed',
        fix: 'run ravu setup',
        status: 'fail',
      })
    })
  })

  it('warns until the owner chooses a browser or none', async () => {
    const root = makeRoot()
    writeProgram(join(root, 'bin', 'agent-browser'), 'exit 0')
    writeSkill(root)
    const { context } = makeContext(root, [])

    await withBin(root, async () => {
      expect(await check(context.home)).toEqual({
        detail: 'no browser chosen',
        fix: 'run ravu setup',
        status: 'warn',
      })
    })
  })

  it('fails until the agent-browser skill is installed', async () => {
    const root = makeRoot()
    writeProgram(join(root, 'bin', 'agent-browser'), 'exit 0')
    mkdirSync(join(root, 'config'), { recursive: true })
    writeFileSync(join(root, 'config', 'agent-browser.json'), JSON.stringify({ cdp: 'ws://127.0.0.1:9222' }))
    const { context } = makeContext(root, [])

    await withBin(root, async () => {
      expect(await check(context.home)).toEqual({
        detail: 'the agent-browser skill is not installed',
        fix: 'run ravu setup',
        status: 'fail',
      })
    })
  })

  it('passes and names the source once all of it is there', async () => {
    const root = makeRoot()
    writeProgram(join(root, 'bin', 'agent-browser'), 'exit 0')
    writeSkill(root)
    mkdirSync(join(root, 'config'), { recursive: true })
    writeFileSync(join(root, 'config', 'agent-browser.json'), JSON.stringify({ cdp: 'ws://127.0.0.1:9222' }))
    const { context } = makeContext(root, [])

    await withBin(root, async () => {
      expect(await check(context.home)).toEqual({ detail: 'CDP ws://127.0.0.1:9222', status: 'pass' })
    })
  })
})
