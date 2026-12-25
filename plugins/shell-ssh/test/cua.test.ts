import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { desktopImage, hasImage } from '@ravu/plugin-shell-docker'
import { afterEach, describe, expect, it } from 'vitest'

import { shellSshBackend } from '../src'

const desktop = Bun.which('docker') !== null && hasImage('docker', desktopImage())
const IMAGE = 'ravu-test-sshd-desktop'
const CUA = 'env DISPLAY=:1 DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/dbus-session cua-driver mcp'

const directories: string[] = []
const containers: string[] = []
const savedPath = process.env.PATH

afterEach(() => {
  process.env.PATH = savedPath
  for (const name of containers.splice(0))
    Bun.spawnSync(['docker', 'rm', '--force', name], { stderr: 'ignore', stdout: 'ignore' })
  for (const directory of directories.splice(0))
    rmSync(directory, { force: true, recursive: true })
})

const docker = (...args: string[]): string => {
  const result = Bun.spawnSync(['docker', ...args], { stderr: 'pipe', stdout: 'pipe' })
  if (result.exitCode !== 0)
    throw new Error(`docker ${args[0]}: ${result.stderr.toString().trim()}`)
  return result.stdout.toString().trim()
}

const ensureImage = (): void => {
  if (Bun.spawnSync(['docker', 'image', 'inspect', IMAGE], { stderr: 'ignore', stdout: 'ignore' }).exitCode === 0)
    return
  const context = mkdtempSync(join(tmpdir(), 'ravu-ssh-image-'))
  directories.push(context)
  writeFileSync(join(context, 'Dockerfile'), `FROM ${desktopImage()}
RUN apt-get update && apt-get install -y --no-install-recommends openssh-server && rm -rf /var/lib/apt/lists/*
`)
  docker('build', '--tag', IMAGE, context)
}

describe.skipIf(!desktop)('cua-driver over ssh into a container with a display', () => {
  it('serves cua-driver through the same connection her shell uses', async () => {
    ensureImage()
    const directory = mkdtempSync(join(tmpdir(), 'ravu-ssh-cua-'))
    directories.push(directory)
    const key = join(directory, 'id')
    Bun.spawnSync([
      'ssh-keygen',
      '-q',
      '-t',
      'ed25519',
      '-N',
      '',
      '-f',
      key,
    ])
    const publicKey = await Bun.file(`${key}.pub`).text()

    const name = `ravu-ssh-cua-${process.pid}`
    containers.push(name)
    docker(
      'run',
      '--detach',
      '--name',
      name,
      '--init',
      '--pids-limit',
      '4096',
      '--shm-size=1g',
      '--publish',
      '127.0.0.1::22',
      '--env',
      `KEY=${publicKey}`,
      '--entrypoint',
      'sh',
      IMAGE,
      '-c',
      'mkdir -p /root/.ssh /run/sshd && echo "$KEY" > /root/.ssh/authorized_keys && desktop-start && exec /usr/sbin/sshd -D -e',
    )
    const port = Number.parseInt(docker('port', name, '22/tcp').split(':').pop() ?? '', 10)
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (Bun.spawnSync([
        'docker',
        'exec',
        name,
        'pgrep',
        'sshd',
      ]).exitCode === 0 && Bun.spawnSync([
        'docker',
        'exec',
        name,
        'xdpyinfo',
        '-display',
        ':1',
      ]).exitCode === 0) {
        break
      }
      await Bun.sleep(200)
    }

    const bin = join(directory, 'bin')
    mkdirSync(bin)
    const real = Bun.which('ssh')
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nexec ${real} -o UserKnownHostsFile=${join(directory, 'known_hosts')} "$@"\n`, { mode: 0o755 })
    process.env.PATH = `${bin}:${savedPath}`

    const workspace = join(directory, 'workspace')
    const attachments = join(directory, 'attachments')
    mkdirSync(workspace)
    mkdirSync(attachments)
    const servers: { config: unknown, name: string }[] = []
    const backend = shellSshBackend({
      attachments,
      cua: CUA,
      host: '127.0.0.1',
      identityFile: key,
      mcp: {
        close: async () => {},
        connectServer: async (name, config) => {
          servers.push({ config, name })
        },
        disconnectServer: async () => {},
        plugin: {
          name: 'mcp',
          tools: () => [],
        },
        skills: () => [],
      },
      port,
      user: 'root',
      workspace,
    })
    await backend.beforeCommand?.()
    await backend.beforeCommand?.()
    expect(servers).toHaveLength(1)
    expect(servers[0]?.name).toBe('cua')

    const { args, command, env } = servers[0]?.config as { args: string[], command: string, env: Record<string, string> }
    const child = Bun.spawn([command, ...args], {
      env: { HOME: process.env.HOME ?? '', PATH: process.env.PATH ?? '', ...env },
      stderr: 'pipe',
      stdin: 'pipe',
      stdout: 'pipe',
    })
    const send = (message: object): void => {
      void child.stdin.write(`${JSON.stringify(message)}\n`)
      void child.stdin.flush()
    }
    send({
      id: 1,
      jsonrpc: '2.0',
      method: 'initialize',
      params: {
        capabilities: {},
        clientInfo: { name: 'test', version: '0' },
        protocolVersion: '2025-06-18',
      },
    })
    send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    send({ id: 2, jsonrpc: '2.0', method: 'tools/list' })
    send({
      id: 3,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { arguments: {}, name: 'list_windows' },
    })
    const lines: { id?: number, result?: { isError?: boolean, tools?: { name: string }[] } }[] = []
    const reader = child.stdout.getReader()
    const decoder = new TextDecoder()
    let buffered = ''
    while (!lines.some(line => line.id === 3)) {
      const { done, value } = await reader.read()
      if (done)
        break
      buffered += decoder.decode(value)
      const parts = buffered.split('\n')
      buffered = parts.pop() ?? ''
      lines.push(...parts.filter(part => part !== '').map(part => JSON.parse(part) as (typeof lines)[number]))
    }
    child.kill()

    expect(lines.find(line => line.id === 2)?.result?.tools?.map(tool => tool.name)).toContain('click')
    expect(lines.find(line => line.id === 3)?.result?.isError).not.toBe(true)

    const { argv, env: shellEnv } = backend.spawn('echo hello from her computer', workspace, false)
    const shellRun = Bun.spawnSync(argv, { env: shellEnv })
    expect(shellRun.stdout.toString()).toBe('hello from her computer\n')
    await backend.cleanup?.()
  }, 120_000)
})
