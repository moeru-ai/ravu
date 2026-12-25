import type { SetupCheck, SetupContext } from '@ravu/setup'

import { log, select } from '@clack/prompts'

import { backendOf, BACKENDS } from './backend'

export const check = async (context: SetupContext): Promise<SetupCheck> => {
  const backend = backendOf(context.config.options('shell'))
  return backend === undefined
    ? { detail: 'no backend chosen', fix: 'run ravu setup shell', status: 'fail' }
    : { detail: backend, status: 'pass' }
}

export const step = async (context: SetupContext): Promise<void> => {
  const backend = await context.ask(select({
    ...context.terminal,
    initialValue: backendOf(context.config.options('shell')) ?? 'local',
    message: 'Where her shell runs',
    options: BACKENDS.map(name => ({ label: name, value: name })),
  }))
  if (backend === 'local')
    log.info('A classifier cannot see what a shell script or a browser will do once allowed, so local mode trusts her with this machine.', { output: context.terminal.output })
  if (backend === 'docker')
    log.info('Her shell runs in a Docker container that keeps its files in the data directory. The container can reach this machine, private addresses and the internet. Only the variables in the [plugins.shell-docker] env table in config.toml are passed into it.', { output: context.terminal.output })
  if (backend === 'ssh')
    log.info('Her shell runs on a machine you reach over SSH. Her workspace and attachments are copied there, and the files she changes there come back when her shell has been idle for 300 seconds or RAVU stops.', { output: context.terminal.output })
  context.config.setOptions('shell', { backend })
  for (const name of BACKENDS)
    context.config.setEnabled(`shell-${name}`, name === backend)
}
