import type { McpServerConfig } from '@ravu/core/mcp'

import process, { env } from 'node:process'

import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'

import { createFileSync } from './sync'

export interface SshBackend {
  beforeCommand: () => Promise<void>
  cleanup: () => Promise<void>
  readFile: (path: string) => Promise<Uint8Array>
  spawn: (command: string, cwd: string, tty: boolean) => { argv: string[], env: Record<string, string> }
}

export interface SshConfig {
  host: string
  identityFile?: string
  port: number
  user: string
}

export interface SshOptions {
  attachments: string
  config: SshConfig
  workspace: string
}

interface Run {
  status: number
  stderr: string
  stdout: Buffer
}

const READ_LIMIT_BYTES = 50 * 1024 * 1024
const REMOTE_BASE = '.ravu'

const quote = (value: string): string => `'${value.replaceAll('\'', '\'\\\'\'')}'`

const controlDirectory = (): string => join(tmpdir(), `ravu-ssh-${process.getuid?.() ?? 'user'}`)

const controlSocket = (config: SshConfig): string =>
  join(controlDirectory(), `${createHash('sha256').update(`${config.user}@${config.host}:${config.port}`).digest('hex').slice(0, 16)}.sock`)

export const sshArgs = (config: SshConfig, extra: string[] = []): string[] => [
  'ssh',
  '-o',
  `ControlPath=${controlSocket(config)}`,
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
  ...(config.port === 22
    ? []
    : [
        '-p',
        String(config.port),
      ]),
  ...(config.identityFile === undefined
    ? []
    : [
        '-i',
        config.identityFile,
      ]),
  ...extra,
  `${config.user}@${config.host}`,
]

export const cuaDriverServer = (config: SshConfig, remote: string): McpServerConfig => ({
  args: [
    ...sshArgs(config).slice(1),
    remote,
  ],
  command: 'ssh',
  env: Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[0] === 'SSH_AUTH_SOCK' && entry[1] !== undefined)),
})

const sshEnvironment = (): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined))

const run = async (argv: string[], timeout = 30_000): Promise<Run> => {
  const child = Bun.spawn(argv, {
    env: sshEnvironment(),
    stderr: 'pipe',
    stdin: 'ignore',
    stdout: 'pipe',
  })
  const timer = setTimeout(() => child.kill('SIGKILL'), timeout)
  try {
    const [stdout, stderr, status] = await Promise.all([
      new Response(child.stdout).arrayBuffer(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    return {
      status,
      stderr: stderr.trim(),
      stdout: Buffer.from(stdout),
    }
  }
  finally {
    clearTimeout(timer)
  }
}

const failure = (what: string, result: Run): string => result.stderr === ''
  ? `${what} exited with ${result.status}`
  : result.stderr

interface Connection {
  attachments: string
  close: () => Promise<void>
  command: (remote: string, tty?: boolean) => string[]
  pull: () => Promise<void>
  push: () => Promise<void>
  read: (path: string) => Promise<Uint8Array>
  workspace: string
}

const connect = async ({ attachments, config, workspace }: SshOptions): Promise<Connection> => {
  const ssh = Bun.which('ssh', { PATH: env.PATH })
  if (ssh === null)
    throw new Error('Her shell is set to ssh, but the ssh command is not installed or in PATH. Install an OpenSSH client.')
  const command = (remote: string, tty = false): string[] => [
    ssh,
    ...sshArgs(config, tty
      ? ['-tt']
      : []).slice(1),
    remote,
  ]
  mkdirSync(controlDirectory(), { mode: 0o700, recursive: true })
  chmodSync(controlDirectory(), 0o700)

  const opened = await run(command('echo \'SSH connection established\''), 15_000)
  if (opened.status !== 0)
    throw new Error(`SSH connection failed: ${failure(`ssh ${config.user}@${config.host}`, opened)}`)

  const home = await run(command('echo $HOME'), 10_000)
  const remoteHome = home.status === 0 && home.stdout.toString().trim() !== ''
    ? home.stdout.toString().trim()
    : config.user === 'root'
      ? '/root'
      : `/home/${config.user}`

  const base = `${remoteHome}/${REMOTE_BASE}`
  const remoteWorkspace = `${base}/workspace`
  const remoteAttachments = `${base}/attachments`
  const made = await run(command([
    'mkdir',
    '-p',
    ...[base, remoteWorkspace, remoteAttachments].map(quote),
  ].join(' ')))
  if (made.status !== 0)
    throw new Error(`the remote directories could not be made: ${failure('mkdir', made)}`)

  const upload = async (localBase: string, remoteBase: string, files: string[]): Promise<void> => {
    if (files.length === 0)
      return
    const parents = [
      ...new Set(files.map(file => posix.dirname(file)).filter(parent => parent !== '.')),
    ]
    if (parents.length > 0) {
      const mkdirs = await run(command([
        'mkdir',
        '-p',
        ...parents.map(parent => quote(`${remoteBase}/${parent}`)),
      ].join(' ')))
      if (mkdirs.status !== 0)
        throw new Error(`the remote directories could not be made: ${failure('mkdir', mkdirs)}`)
    }
    const tar = Bun.spawn([
      'tar',
      'cf',
      '-',
      '-C',
      localBase,
      '--',
      ...files,
    ], {
      stderr: 'pipe',
      stdin: 'ignore',
      stdout: 'pipe',
    })
    const extract = Bun.spawn(command(`tar xf - --no-overwrite-dir -C ${quote(remoteBase)}`), {
      env: sshEnvironment(),
      stderr: 'pipe',
      stdin: tar.stdout,
      stdout: 'pipe',
    })
    const [tarStatus, sshStatus, tarStderr, sshStderr] = await Promise.all([
      tar.exited,
      extract.exited,
      new Response(tar.stderr).text(),
      new Response(extract.stderr).text(),
    ])
    if (tarStatus !== 0)
      throw new Error(`tar could not read ${localBase}: ${tarStderr.trim()}`)
    if (sshStatus !== 0)
      throw new Error(`the files did not reach the remote workspace: ${sshStderr.trim()}`)
  }

  const remove = async (paths: string[]): Promise<void> => {
    if (paths.length === 0)
      return
    const removed = await run(command([
      'rm',
      '-f',
      ...paths.map(quote),
    ].join(' ')), 10_000)
    if (removed.status !== 0)
      throw new Error(`the remote files could not be removed: ${failure('rm', removed)}`)
  }

  const download = async (destination: string, remoteBase: string): Promise<void> => {
    const child = Bun.spawn(command(`tar cf - -C ${quote(remoteBase)} .`), {
      env: sshEnvironment(),
      stderr: 'pipe',
      stdin: 'ignore',
      stdout: 'pipe',
    })
    const [, stderr, status] = await Promise.all([
      Bun.write(destination, child.stdout),
      new Response(child.stderr).text(),
      child.exited,
    ])
    if (status !== 0)
      throw new Error(`the remote workspace did not come back: ${stderr.trim()}`)
  }

  const sync = createFileSync({
    roots: [
      { local: workspace, remote: remoteWorkspace },
      { local: attachments, remote: remoteAttachments, uploadOnly: true },
    ],
    transport: { download, remove, upload },
  })
  await sync.push(true)

  const close = async (): Promise<void> => {
    const socket = controlSocket(config)
    if (!existsSync(socket))
      return
    await run([
      ssh,
      '-o',
      `ControlPath=${socket}`,
      '-O',
      'exit',
      `${config.user}@${config.host}`,
    ], 5_000).catch(() => undefined)
    rmSync(socket, { force: true })
  }

  return {
    attachments: remoteAttachments,
    close,
    command,
    pull: sync.pull,
    push: async () => sync.push(),
    read: async (path) => {
      const result = await run(command(`set -o pipefail; head -c ${READ_LIMIT_BYTES + 1} < ${quote(path)} | base64 | tr -d '\\n'`), 120_000)
      if (result.status !== 0)
        throw new Error(failure(`reading ${path}`, result))
      const data = Buffer.from(result.stdout.toString(), 'base64')
      if (data.length > READ_LIMIT_BYTES)
        throw new Error(`${path} is larger than ${READ_LIMIT_BYTES} bytes`)
      return data
    },
    workspace: remoteWorkspace,
  }
}

const remoteCwd = (connection: Connection, cwd: string, localWorkspace: string): string => {
  if (!cwd.startsWith(`${localWorkspace}/`) && cwd !== localWorkspace)
    throw new Error(`her shell over ssh mirrors her workspace at ${connection.workspace}, so it cannot reach ${cwd}`)
  const relativePath = cwd.slice(localWorkspace.length).replace(/^\/+/, '')
  return relativePath === ''
    ? connection.workspace
    : `${connection.workspace}/${relativePath}`
}

const remotePath = (connection: Connection, path: string, { attachments, workspace }: SshOptions): string => {
  if (path === workspace || path.startsWith(`${workspace}/`))
    return remoteCwd(connection, path, workspace)
  if (path === attachments || path.startsWith(`${attachments}/`))
    return `${connection.attachments}${path.slice(attachments.length)}`
  throw new Error(`her shell over ssh mirrors her workspace at ${connection.workspace}, so it cannot read ${path}`)
}

export const sshBackend = (options: SshOptions): SshBackend => {
  let connection: Connection | undefined
  let opening: Promise<Connection> | undefined
  const open = async (): Promise<Connection> => {
    if (connection !== undefined)
      return Promise.resolve(connection)
    opening ??= connect(options)
      .then((opened) => {
        connection = opened
        return opened
      })
      .finally(() => {
        opening = undefined
      })
    return opening
  }

  return {
    beforeCommand: async () => {
      const opened = await open()
      await opened.push()
    },
    cleanup: async () => {
      if (connection === undefined)
        return
      await connection.pull()
      await connection.close()
      connection = undefined
    },
    readFile: async (path) => {
      const opened = await open()
      return opened.read(remotePath(opened, path, options))
    },
    spawn: (command, cwd, tty) => {
      if (connection === undefined)
        throw new Error('her shell over ssh has no connection; send nothing before a command has opened one')
      const inner = `export ATTACHMENTS=${quote(connection.attachments)}; cd ${quote(remoteCwd(connection, cwd, options.workspace))} && ${command}`
      return {
        argv: connection.command(`bash -c ${quote(inner)}`, tty),
        env: sshEnvironment(),
      }
    },
  }
}
