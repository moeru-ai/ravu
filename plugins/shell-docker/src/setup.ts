import type { SetupCheck, SetupContext } from '@ravu/setup'

import process from 'node:process'

import { confirm, text } from '@clack/prompts'

import { buildImages, containerName, containerRuntime, hasImage, imageOf } from './docker'

const forwardedNames = (context: SetupContext): string[] => {
  const { env } = context.config.options('shell-docker')
  return typeof env === 'object' && env !== null
    ? Object.keys(env)
    : []
}

const run = (args: string[]) => Bun.spawnSync(args, {
  env: process.env,
  stderr: 'pipe',
  stdout: 'pipe',
})

export const check = async (context: SetupContext): Promise<SetupCheck> => {
  const runtime = containerRuntime()
  if (runtime === undefined) {
    return {
      detail: 'none of docker, podman or nerdctl found',
      fix: 'install Docker, Podman or nerdctl and put its command in PATH',
      status: 'fail',
    }
  }
  const result = run([runtime, 'version'])
  if (result.exitCode !== 0) {
    const failure = result.stderr.toString().trim().split(/\r?\n/)[0]
    return {
      detail: failure === ''
        ? `${runtime} version exited with ${result.exitCode}`
        : failure,
      fix: `start ${runtime}, or check that your user may reach it`,
      status: 'fail',
    }
  }

  const display = context.config.options('shell-docker').display === true
  const image = imageOf(display)
  if (!hasImage(runtime, image)) {
    return {
      detail: `the image ${image} is not built`,
      fix: 'run ravu setup shell-docker to build it',
      status: 'fail',
    }
  }
  if (!display)
    return { detail: `${runtime} answers; her image is built`, status: 'pass' }

  const name = containerName(context.home.data)
  const container = run([
    runtime,
    'inspect',
    '--format',
    '{{.State.Running}}',
    name,
  ])
  if (container.exitCode !== 0 || container.stdout.toString().trim() !== 'true') {
    return {
      detail: `${runtime} answers; the display starts with her shell`,
      status: 'pass',
    }
  }

  const probe = run([
    runtime,
    'exec',
    name,
    'env',
    'DISPLAY=:1',
    'DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/dbus-session',
    'sh',
    '-c',
    'xdpyinfo >/dev/null && command -v agent-browser >/dev/null && command -v cua-driver >/dev/null',
  ])
  return probe.exitCode === 0
    ? {
        detail: 'the display answers; agent-browser and cua-driver are installed',
        status: 'pass',
      }
    : {
        detail: 'the display does not answer, or agent-browser or cua-driver is missing',
        fix: 'start her shell, then run ravu doctor again',
        status: 'fail',
      }
}

export const step = async (context: SetupContext): Promise<void> => {
  const answer = await context.ask(text({
    ...context.terminal,
    defaultValue: forwardedNames(context).join(', '),
    message: 'Environment variables to forward into the container, separated by commas',
    placeholder: 'OPENAI_API_KEY',
  }))
  const names = answer.split(',').map(name => name.trim()).filter(name => name !== '')
  const display = await context.ask(confirm({
    ...context.terminal,
    initialValue: context.config.options('shell-docker').display === true,
    message: 'Give her a display in the container, with a browser and computer use (builds an image of about 1 GB)?',
  }))
  context.config.setOptions('shell-docker', {
    display: display || undefined,
    env: Object.fromEntries(names.map(name => [name, `\${${name}}`])),
  })
  const runtime = containerRuntime()
  if (runtime === undefined)
    throw new Error('her shell needs Docker, Podman or nerdctl')
  await context.withSpinner('Building her image', async () => {
    buildImages(runtime, display)
  })
}
