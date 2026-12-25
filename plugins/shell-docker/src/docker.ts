import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { env } from 'node:process'

import { attachmentsDirectory } from '@ravu/core'

import { desktopStart, dockerfile } from './desktop'
import { shellDockerfile } from './image'

export interface DockerShellOptions {
  dataHome: string
  display?: boolean
  env?: Record<string, string>
  runtime: string
  workspace: string
}

export const IMAGE = 'ghcr.io/astral-sh/uv:debian'
const SHELL_IMAGE = 'ravu-shell'
const DESKTOP_IMAGE = 'ravu-shell-desktop'
const RUNTIMES = ['docker', 'podman', 'nerdctl']
const HOME_IN_CONTAINER = '/root'
const WORKSPACE_IN_CONTAINER = '/workspace'
const DESKTOP_ENV = {
  AGENT_BROWSER_CONFIG: '/root/.agent-browser/config.json',
  DBUS_SESSION_BUS_ADDRESS: 'unix:path=/tmp/dbus-session',
  DISPLAY: ':1',
}

export const containerRuntime = (): string | undefined =>
  RUNTIMES.find(name => Bun.which(name, { PATH: env.PATH }) !== null)

export const containerName = (dataHome: string): string =>
  `ravu-shell-${createHash('sha256').update(dataHome).digest('hex').slice(0, 12)}`

const tagOf = (name: string, ...parts: readonly string[]): string => {
  const hash = createHash('sha256')
  for (const part of parts)
    hash.update(part)
  return `${name}:${hash.digest('hex').slice(0, 12)}`
}

export const shellImage = (): string => tagOf(SHELL_IMAGE, IMAGE, shellDockerfile)

export const desktopImage = (): string => tagOf(DESKTOP_IMAGE, shellImage(), dockerfile, desktopStart)

export const imageOf = (display: boolean): string => display
  ? desktopImage()
  : shellImage()

const run = (args: string[]): { status: number, stderr: string, stdout: string } => {
  const result = Bun.spawnSync(args, {
    env,
    stderr: 'pipe',
    stdout: 'pipe',
  })
  return {
    status: result.exitCode ?? 1,
    stderr: result.stderr.toString().trim(),
    stdout: result.stdout.toString().trim(),
  }
}

export const hasImage = (runtime: string, image: string): boolean =>
  run([
    runtime,
    'image',
    'inspect',
    image,
  ]).status === 0

const buildImage = (runtime: string, image: string, files: Record<string, string>, base: string): void => {
  if (hasImage(runtime, image))
    return
  const context = mkdtempSync(join(tmpdir(), 'ravu-image-'))
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(context, name), text)
  const built = run([
    runtime,
    'build',
    '--build-arg',
    `BASE_IMAGE=${base}`,
    '--tag',
    image,
    context,
  ])
  rmSync(context, { force: true, recursive: true })
  if (built.status !== 0)
    throw new Error(`the image ${image} did not build: ${built.stderr}`)
}

export const buildImages = (runtime: string, display: boolean): void => {
  buildImage(runtime, shellImage(), { Dockerfile: shellDockerfile }, IMAGE)
  if (display)
    buildImage(runtime, desktopImage(), { 'desktop-start': desktopStart, 'Dockerfile': dockerfile }, shellImage())
}

const writeBrowserConfig = (dataHome: string): void => {
  const home = join(dataHome, 'docker', 'home')
  const directory = join(home, '.agent-browser')
  mkdirSync(directory, { recursive: true })
  mkdirSync(join(home, '.ravu-chrome'), { recursive: true })
  const browserConfig = JSON.stringify({
    headed: true,
    profile: '/root/.ravu-chrome',
  }, null, 2)
  writeFileSync(join(directory, 'config.json'), `${browserConfig}\n`)
}

const containerCwd = (workspace: string, cwd: string): string => {
  const path = relative(workspace, cwd)
  if (path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path))
    throw new Error(`the container mounts only her workspace at ${WORKSPACE_IN_CONTAINER}, so it cannot reach ${cwd}`)
  return path === ''
    ? WORKSPACE_IN_CONTAINER
    : `${WORKSPACE_IN_CONTAINER}/${path.split(/[\\/]/).join('/')}`
}

export const createArgs = ({ dataHome, display = false, runtime, workspace }: DockerShellOptions): string[] => [
  runtime,
  'run',
  '--detach',
  '--name',
  containerName(dataHome),
  '--init',
  '--cap-drop',
  'ALL',
  '--cap-add',
  'DAC_OVERRIDE',
  '--cap-add',
  'CHOWN',
  '--cap-add',
  'FOWNER',
  '--cap-add',
  'SETGID',
  '--cap-add',
  'SETUID',
  '--security-opt',
  'no-new-privileges',
  '--pids-limit',
  display ? '4096' : '256',
  ...(display
    ? [
        '--hostname',
        containerName(dataHome),
        '--shm-size=1g',
      ]
    : []),
  '--entrypoint',
  'sleep',
  '--volume',
  `${workspace}:${WORKSPACE_IN_CONTAINER}`,
  '--volume',
  `${join(dataHome, 'docker', 'home')}:${HOME_IN_CONTAINER}`,
  '--volume',
  `${attachmentsDirectory(dataHome)}:${attachmentsDirectory(dataHome)}:ro`,
  imageOf(display),
  'infinity',
]

export const execArgs = ({ dataHome, display = false, env: forwarded, runtime, workspace }: DockerShellOptions, command: string, cwd: string, tty: boolean): string[] => [
  runtime,
  'exec',
  '--interactive',
  ...(tty
    ? ['--tty']
    : []),
  '--workdir',
  containerCwd(workspace, cwd),
  '--env',
  `ATTACHMENTS=${attachmentsDirectory(dataHome)}`,
  ...Object.entries(forwarded ?? {}).flatMap(([name, value]) => [
    '--env',
    `${name}=${value}`,
  ]),
  ...(display
    ? Object.entries(DESKTOP_ENV).flatMap(([name, value]) => [
        '--env',
        `${name}=${value}`,
      ])
    : []),
  containerName(dataHome),
  'bash',
  '-c',
  command,
]

export const stopDockerShell = ({ dataHome, remove = false, runtime }: Pick<DockerShellOptions, 'dataHome' | 'runtime'> & { remove?: boolean }): void => {
  const name = containerName(dataHome)
  if (run([runtime, 'inspect', name]).status !== 0)
    return
  const stopped = run(remove
    ? [runtime, 'rm', '--force', name]
    : [runtime, 'stop', name])
  if (stopped.status !== 0)
    throw new Error(`the container did not stop: ${stopped.stderr}`)
}

export const startDockerShell = (options: DockerShellOptions): ((command: string, cwd: string, tty: boolean) => string[]) => {
  mkdirSync(join(options.dataHome, 'docker', 'home'), { recursive: true })
  mkdirSync(attachmentsDirectory(options.dataHome), { recursive: true })

  buildImages(options.runtime, options.display === true)
  if (options.display === true)
    writeBrowserConfig(options.dataHome)

  const name = containerName(options.dataHome)
  const image = run([
    options.runtime,
    'inspect',
    '--format',
    '{{.Config.Image}}',
    name,
  ])
  if (image.status === 0 && image.stdout !== imageOf(options.display === true))
    stopDockerShell({ ...options, remove: true })
  const state = run([
    options.runtime,
    'inspect',
    '--format',
    '{{.State.Running}}',
    name,
  ])
  if (state.status !== 0) {
    const created = run(createArgs(options))
    if (created.status !== 0)
      throw new Error(`the container did not start: ${created.stderr}`)
  }
  else if (state.stdout !== 'true') {
    const started = run([
      options.runtime,
      'start',
      name,
    ])
    if (started.status !== 0)
      throw new Error(`the container did not start: ${started.stderr}`)
  }

  if (options.display === true) {
    const telemetry = run([
      options.runtime,
      'exec',
      name,
      'env',
      `HOME=${HOME_IN_CONTAINER}`,
      'cua-driver',
      'telemetry',
      'disable',
    ])
    if (telemetry.status !== 0)
      throw new Error(`cua-driver telemetry was not turned off: ${telemetry.stderr}`)
    const desktop = run([
      options.runtime,
      'exec',
      name,
      'sh',
      '-c',
      'desktop-start || desktop-start',
    ])
    if (desktop.status !== 0)
      throw new Error(`the display did not start: ${desktop.stderr}`)
  }

  return (command, cwd, tty) => execArgs(options, command, cwd, tty)
}

export const dockerEnvironment = (): Record<string, string> => ({
  HOME: env.HOME ?? homedir(),
  PATH: env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
})
