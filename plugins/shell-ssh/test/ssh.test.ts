import { Buffer } from 'node:buffer'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import { shell } from '@ravu/plugin-shell'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { shellSshBackend, sshArgs } from '../src'

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='

const FAKE_SSH = `#!/usr/bin/env bash
host="$FAKE_SSH_HOST"
args=("$@")
start=-1
i=0
while [ $i -lt \${#args[@]} ]; do
  case "\${args[$i]}" in
    -o|-p|-i|-l|-O) i=$((i+2));;
    -*) i=$((i+1));;
    *)
      if [ "\${args[$i]}" = "$host" ]; then start=$((i+1)); break; fi
      i=$((i+1));;
  esac
done
if [ $start -lt 0 ]; then exit 0; fi
command="\${args[*]:$start}"
if [ -z "$command" ]; then exit 0; fi
HOME="$FAKE_SSH_HOME" exec bash -c "$command"
`

interface Harness {
  attachments: string
  call: (name: string, args: Record<string, unknown>) => Promise<unknown>
  remoteAttachments: string
  remoteHome: string
  remoteWorkspace: string
  stop: () => Promise<void>
  workspace: string
}

const directories: string[] = []
const saved = new Map<string, string | undefined>()

const make = (prefix: string): string => {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  directories.push(directory)
  return directory
}

const start = async (): Promise<Harness> => {
  const workspace = make('ravu-ssh-workspace-')
  const attachments = make('ravu-ssh-attachments-')
  const remoteHome = make('ravu-ssh-remote-')
  const bin = make('ravu-ssh-bin-')
  const ssh = join(bin, 'ssh')
  writeFileSync(ssh, FAKE_SSH)
  chmodSync(ssh, 0o755)
  process.env.PATH = `${bin}:${process.env.PATH}`
  process.env.FAKE_SSH_HOST = 'her@example.com'
  process.env.FAKE_SSH_HOME = remoteHome

  const plugin = shell({
    attachments,
    backend: shellSshBackend({
      attachments,
      host: 'example.com',
      port: 22,
      user: 'her',
      workspace,
    }),
    secrets: [],
    workspace,
  })
  const cleanup = await plugin.setup?.({
    commit: async () => [],
    journal: {
      query: async () => [],
    },
    on: () => () => {},
  })
  const tools = (plugin.tools?.() ?? []) as { execute?: (args: Record<string, unknown>, context: { callId: string }) => Promise<unknown>, name: string }[]
  return {
    attachments,
    call: async (name, args) => {
      const found = tools.find(candidate => candidate.name === name)
      if (found?.execute === undefined)
        throw new Error(`no tool ${name}`)
      return found.execute(args, {
        callId: crypto.randomUUID(),
      })
    },
    remoteAttachments: join(remoteHome, '.ravu', 'attachments'),
    remoteHome,
    remoteWorkspace: join(remoteHome, '.ravu', 'workspace'),
    stop: async () => {
      await cleanup?.()
    },
    workspace,
  }
}

beforeEach(() => {
  for (const name of [
    'FAKE_SSH_HOME',
    'FAKE_SSH_HOST',
    'PATH',
  ])
    saved.set(name, process.env[name])
})

afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined)
      delete process.env[name]
    else process.env[name] = value
  }
  saved.clear()
  for (const directory of directories.splice(0))
    rmSync(directory, { force: true, recursive: true })
})

describe('the ssh command', () => {
  it('keeps one connection open, never asks for a password and trusts a new host key', () => {
    expect(sshArgs({
      host: 'example.com',
      identityFile: '/home/owner/.ssh/id_ed25519',
      port: 2222,
      user: 'her',
    })).toEqual([
      'ssh',
      '-o',
      expect.stringMatching(/^ControlPath=.*\.sock$/),
      '-o',
      'ControlMaster=auto',
      '-o',
      'ControlPersist=300',
      '-o',
      'BatchMode=yes',
      '-o',
      'StrictHostKeyChecking=accept-new',
      '-o',
      'ConnectTimeout=10',
      '-p',
      '2222',
      '-i',
      '/home/owner/.ssh/id_ed25519',
      'her@example.com',
    ])
  })

  it('puts the control socket in a per-user private directory', async () => {
    const args = sshArgs({ host: 'example.com', port: 22, user: 'her' })
    const controlPath = args[2]
    expect(controlPath).toMatch(/^ControlPath=/)
    const socket = controlPath.slice('ControlPath='.length)
    const directory = dirname(socket)
    expect(basename(directory)).toBe(`ravu-ssh-${process.getuid?.() ?? 'user'}`)
    expect(dirname(directory)).toBe(tmpdir())

    const harness = await start()
    await harness.call('exec_command', { cmd: 'true', yield_time_ms: 10_000 })
    expect(statSync(directory).mode & 0o777).toBe(0o700)
    await harness.stop()
  })

  it('leaves out the port and the identity file when they are the defaults', () => {
    expect(sshArgs({ host: 'example.com', port: 22, user: 'her' })).toEqual([
      'ssh',
      '-o',
      expect.stringMatching(/^ControlPath=.*\.sock$/),
      '-o',
      'ControlMaster=auto',
      '-o',
      'ControlPersist=300',
      '-o',
      'BatchMode=yes',
      '-o',
      'StrictHostKeyChecking=accept-new',
      '-o',
      'ConnectTimeout=10',
      'her@example.com',
    ])
  })
})

describe('her shell over ssh', () => {
  it('sends her workspace and attachments, then runs the command there', async () => {
    const harness = await start()
    writeFileSync(join(harness.workspace, 'notes.txt'), 'hello from this machine')
    writeFileSync(join(harness.attachments, 'photo.png'), 'attachment bytes')

    const output = String(await harness.call('exec_command', {
      cmd: 'cat notes.txt; pwd',
      yield_time_ms: 10_000,
    }))

    expect(output).toContain('hello from this machine')
    expect(output).toContain(harness.remoteWorkspace)
    expect(output).toContain('[exit code: 0]')
    expect(readFileSync(join(harness.remoteWorkspace, 'notes.txt'), 'utf8')).toBe('hello from this machine')
    expect(readFileSync(join(harness.remoteAttachments, 'photo.png'), 'utf8')).toBe('attachment bytes')
    await harness.stop()
  })

  it('refuses a working directory outside her workspace', async () => {
    const harness = await start()
    await expect(harness.call('exec_command', {
      cmd: 'ls',
      workdir: '/etc',
    })).rejects.toThrow('mirrors her workspace')
    await harness.stop()
  })

  it('brings her files back when RAVU stops, last write wins', async () => {
    const harness = await start()
    writeFileSync(join(harness.workspace, 'MEMORY.md'), 'before')
    await harness.call('exec_command', {
      cmd: 'printf after > MEMORY.md; printf new > SKILL.md',
      yield_time_ms: 10_000,
    })
    await harness.stop()

    expect(readFileSync(join(harness.workspace, 'MEMORY.md'), 'utf8')).toBe('after')
    expect(readFileSync(join(harness.workspace, 'SKILL.md'), 'utf8')).toBe('new')
  })

  it('reads an attachment on this machine and any other file there', async () => {
    const harness = await start()
    writeFileSync(join(harness.workspace, 'pixel.png'), Buffer.from(PIXEL, 'base64'))
    await harness.call('exec_command', {
      cmd: 'true',
      yield_time_ms: 10_000,
    })

    const remote = await harness.call('view_image', {
      path: join(harness.workspace, 'pixel.png'),
    }) as { type: string }[]
    expect(remote[1]?.type).toBe('image')

    const attachment = join(harness.attachments, 'notes.txt')
    writeFileSync(attachment, 'not an image')
    const local = await harness.call('view_image', {
      path: attachment,
    }) as { text?: string, type: string }[]
    expect(local[0]?.type === 'text'
      ? local[0].text
      : '').toMatch(/^\[attachment [0-9a-f]{64}\.txt: notes\.txt, text\/plain, 12\]$/)
    expect(existsSync(join(harness.remoteAttachments, 'notes.txt'))).toBe(false)
    await harness.stop()
  })
})
