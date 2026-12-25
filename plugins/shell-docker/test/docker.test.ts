import process from 'node:process'

import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { containerName, containerRuntime, createArgs, cuaDriverServer, desktopImage, dockerBackend, execArgs, hasImage, IMAGE, shellImage } from '../src'
import { dockerEnvironment } from '../src/docker'

const dataHome = '/home/owner/.local/share/ravu'
const workspace = '/home/owner/Documents/ravu'
const env = { OPENAI_API_KEY: 'sk-openai-test' }
const containers: string[] = []

afterEach(() => {
  for (const name of containers.splice(0))
    Bun.spawnSync(['docker', 'rm', '--force', name], { stderr: 'ignore', stdout: 'ignore' })
})

describe('the container runtime', () => {
  it('prefers docker, then podman, then nerdctl, and finds none on an empty PATH', () => {
    const bin = mkdtempSync(join(tmpdir(), 'ravu-shell-runtime-'))
    const install = (name: string): void => {
      writeFileSync(join(bin, name), '#!/bin/sh\n', { mode: 0o755 })
    }
    const original = process.env.PATH
    process.env.PATH = bin
    try {
      expect(containerRuntime()).toBeUndefined()
      install('nerdctl')
      expect(containerRuntime()).toBe('nerdctl')
      install('podman')
      expect(containerRuntime()).toBe('podman')
      install('docker')
      expect(containerRuntime()).toBe('docker')
    }
    finally {
      process.env.PATH = original
    }
  })
})

describe('the docker command', () => {
  it('runs one named container with the hardened flags and the three mounts', () => {
    expect(createArgs({ dataHome, runtime: 'docker', workspace })).toEqual([
      'docker',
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
      '256',
      '--entrypoint',
      'sleep',
      '--volume',
      `${workspace}:/workspace`,
      '--volume',
      `${dataHome}/docker/home:/root`,
      '--volume',
      `${dataHome}/attachments:${dataHome}/attachments:ro`,
      shellImage(),
      'infinity',
    ])
  })

  it('adds the display flags, the stable hostname and the desktop image only when a display is wanted', () => {
    const args = createArgs({
      dataHome,
      display: true,
      runtime: 'docker',
      workspace,
    })
    expect(args[args.indexOf('--pids-limit') + 1]).toBe('4096')
    expect(args[args.indexOf('--hostname') + 1]).toBe(containerName(dataHome))
    expect(args).toContain('--shm-size=1g')
    expect(args).toContain(desktopImage())
    expect(args.filter(arg => arg === '--pids-limit')).toHaveLength(1)
    expect(args).not.toContain('256')
  })

  it('tags her images with what they are built from', () => {
    expect(shellImage()).toMatch(/^ravu-shell:[0-9a-f]{12}$/)
    expect(desktopImage()).toMatch(/^ravu-shell-desktop:[0-9a-f]{12}$/)
    expect(desktopImage()).toBe(desktopImage())
    expect(shellImage()).not.toBe(IMAGE)
  })

  it('runs cua-driver through docker exec in the container', () => {
    expect(cuaDriverServer('docker', dataHome)).toEqual({
      args: [
        'exec',
        '--interactive',
        containerName(dataHome),
        'env',
        'DISPLAY=:1',
        'DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/dbus-session',
        'cua-driver',
        'mcp',
      ],
      command: 'docker',
    })
  })

  it('names the container after the data directory', () => {
    expect(containerName(dataHome)).toMatch(/^ravu-shell-[0-9a-f]{12}$/)
    expect(containerName(dataHome)).toBe(containerName(dataHome))
    expect(containerName(dataHome)).not.toBe(containerName(`${dataHome}/other`))
    expect(containerName(dataHome)).not.toContain('owner')
  })

  it('execs in the container, with the workspace path translated and $ATTACHMENTS set', () => {
    expect(execArgs({ dataHome, runtime: 'docker', workspace }, 'ls', join(workspace, 'notes'), false)).toEqual([
      'docker',
      'exec',
      '--interactive',
      '--workdir',
      '/workspace/notes',
      '--env',
      `ATTACHMENTS=${dataHome}/attachments`,
      containerName(dataHome),
      'bash',
      '-c',
      'ls',
    ])
  })

  it('passes the forwarded variables into the container', () => {
    expect(execArgs({
      dataHome,
      env,
      runtime: 'docker',
      workspace,
    }, 'env', workspace, false)).toContainEqual('OPENAI_API_KEY=sk-openai-test')
  })

  it('asks for a tty only when the caller does', () => {
    expect(execArgs({ dataHome, runtime: 'docker', workspace }, 'bash', workspace, true)).toContain('--tty')
  })

  it('gives a displayed shell DISPLAY, the session bus and agent-browser\'s config', () => {
    const args = execArgs({
      dataHome,
      display: true,
      runtime: 'docker',
      workspace,
    }, 'env', workspace, false)
    expect(args).toContain('DISPLAY=:1')
    expect(args).toContain('DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/dbus-session')
    expect(args).toContain('AGENT_BROWSER_CONFIG=/root/.agent-browser/config.json')
    expect(execArgs({ dataHome, runtime: 'docker', workspace }, 'env', workspace, false)).not.toContain('DISPLAY=:1')
  })

  it('refuses a working directory the container does not mount', () => {
    expect(() => execArgs({ dataHome, runtime: 'docker', workspace }, 'ls', '/etc', false))
      .toThrow('the container mounts only her workspace at /workspace, so it cannot reach /etc')
    expect(() => execArgs({ dataHome, runtime: 'docker', workspace }, 'ls', '/home/owner/Documents', false))
      .toThrow('cannot reach')
  })
})

const image = Bun.which('docker') !== null && hasImage('docker', shellImage())

describe.skipIf(!image)('inside a real container', () => {
  it('starts the container with the first command, keeps her files and installed things across a restart, and only stops it on cleanup', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ravu-shell-docker-'))
    const data = join(directory, 'data')
    const herWorkspace = join(directory, 'workspace')
    mkdirSync(join(data, 'attachments'), { recursive: true })
    mkdirSync(herWorkspace, { recursive: true })
    writeFileSync(join(data, 'attachments', 'sample.txt'), 'from the store')
    containers.push(containerName(data))

    const id = (): string => Bun.spawnSync([
      'docker',
      'inspect',
      '--format',
      '{{.Id}}',
      containerName(data),
    ], { stderr: 'ignore', stdout: 'pipe' }).stdout.toString().trim()

    const first = dockerBackend({ dataHome: data, env, workspace: herWorkspace })
    const run = async (backend: typeof first, command: string): Promise<string> => {
      await backend.beforeCommand?.()
      const { argv, env } = backend.spawn(command, herWorkspace, false)
      const result = Bun.spawnSync(argv, { cwd: herWorkspace, env })
      return `${result.stdout.toString()}${result.stderr.toString()}`
    }

    expect(id()).toBe('')
    expect(await run(first, 'uname -s')).toContain('Linux')
    expect(await run(first, 'printf %s "$OPENAI_API_KEY"')).toContain('sk-openai-test')
    expect(await run(first, 'acpx --version && fwt --version')).toMatch(/0\.21\.1[\s\S]*0\.0\.6/)
    expect(await run(first, 'printf \'%s\\n\' "$ATTACHMENTS"; cat "$ATTACHMENTS/sample.txt"')).toContain('from the store')
    await run(first, 'mkdir -p sub; printf kept > sub/file.txt; printf installed > /opt/installed.txt')
    expect(existsSync(join(herWorkspace, 'sub', 'file.txt'))).toBe(true)

    const container = id()
    expect(container).not.toBe('')

    const again = dockerBackend({ dataHome: data, env, workspace: herWorkspace })
    expect(await run(again, 'cat sub/file.txt')).toContain('kept')
    expect(id()).toBe(container)

    expect(await run(again, 'cat /opt/installed.txt')).toContain('installed')

    await again.cleanup?.()
    expect(id()).toBe(container)
    const running = (): string => Bun.spawnSync([
      'docker',
      'inspect',
      '--format',
      '{{.State.Running}}',
      containerName(data),
    ], { stderr: 'ignore', stdout: 'pipe' }).stdout.toString().trim()
    expect(running()).toBe('false')

    const afterStop = dockerBackend({ dataHome: data, env, workspace: herWorkspace })
    expect(await run(afterStop, 'cat /opt/installed.txt')).toContain('installed')
    expect(id()).toBe(container)
    expect(dockerEnvironment().PATH).toBeDefined()
  })
})

describe.skipIf(!image || !hasImage('docker', desktopImage()))('inside a real display container', () => {
  it('starts the display, the session bus and her browser settings from the volume', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ravu-shell-display-'))
    const data = join(directory, 'data')
    const herWorkspace = join(directory, 'workspace')
    mkdirSync(join(data, 'attachments'), { recursive: true })
    mkdirSync(herWorkspace, { recursive: true })
    containers.push(containerName(data))

    const backend = dockerBackend({
      cua: false,
      dataHome: data,
      display: true,
      env,
      workspace: herWorkspace,
    })
    await backend.beforeCommand?.()
    const run = (command: string): string => {
      const { argv, env } = backend.spawn(command, herWorkspace, false)
      const result = Bun.spawnSync(argv, { cwd: herWorkspace, env })
      return result.stdout.toString() + result.stderr.toString()
    }

    expect(run('printf \'%s\n\' "$DISPLAY" "$DBUS_SESSION_BUS_ADDRESS" "$AGENT_BROWSER_CONFIG"; xdpyinfo >/dev/null && command -v agent-browser && command -v cua-driver; cat "$AGENT_BROWSER_CONFIG"'))
      .toContain('"profile": "/root/.ravu-chrome"')

    run('pkill -x Xvnc; while pgrep -x Xvnc; do sleep 0.1; done; printf \'%10d\\n\' 1 >/tmp/.X1-lock')
    const restarted = dockerBackend({
      cua: false,
      dataHome: data,
      display: true,
      env,
      workspace: herWorkspace,
    })
    await restarted.beforeCommand?.()
    expect(run('xdpyinfo >/dev/null && echo answers')).toContain('answers')

    await backend.cleanup?.()
    expect(Bun.spawnSync([
      'docker',
      'inspect',
      '--format',
      '{{.State.Running}}',
      containerName(data),
    ], { stderr: 'ignore', stdout: 'pipe' }).stdout.toString().trim()).toBe('false')
  })
})
