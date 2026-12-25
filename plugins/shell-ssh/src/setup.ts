import type { SetupCheck, SetupContext } from '@ravu/setup'

import process from 'node:process'

import { userInfo } from 'node:os'

import { text } from '@clack/prompts'

import { sshOptionsSchema } from './index'
import { sshArgs } from './ssh'

const settingsOf = (context: SetupContext) => {
  const parsed = sshOptionsSchema.safeParse(context.config.options('shell-ssh'))
  return parsed.success
    ? parsed.data
    : undefined
}

export const check = async (context: SetupContext): Promise<SetupCheck> => {
  const settings = settingsOf(context)
  if (settings === undefined)
    return { detail: 'no host or user', fix: 'run ravu setup shell-ssh', status: 'fail' }
  const { host, identity_file: identityFile, port, user } = settings
  if (Bun.which('ssh', { PATH: process.env.PATH }) === null) {
    return {
      detail: 'not found',
      fix: 'install an OpenSSH client and put the ssh command in PATH',
      status: 'fail',
    }
  }
  const result = Bun.spawnSync(sshArgs({
    host,
    ...(identityFile !== undefined && { identityFile }),
    port,
    user,
  }, ['echo ok']), { env: process.env, stderr: 'pipe', stdout: 'pipe' })
  if (result.exitCode === 0)
    return { detail: `${user}@${host} answers`, status: 'pass' }
  const failure = result.stderr.toString().trim().split(/\r?\n/)[0]
  return {
    detail: failure === ''
      ? `ssh exited with ${result.exitCode}`
      : failure,
    fix: `check that ${host} is up and that ${user} may log in with the key and the [plugins.shell-ssh] table in config.toml`,
    status: 'fail',
  }
}

export const step = async (context: SetupContext): Promise<void> => {
  const current = settingsOf(context)
  const host = await context.ask(text({
    ...context.terminal,
    defaultValue: current?.host,
    message: 'Host',
    placeholder: 'the name or address ssh reaches',
    validate: value => value === undefined || value === ''
      ? 'A host is needed.'
      : undefined,
  }))
  const user = await context.ask(text({
    ...context.terminal,
    defaultValue: current?.user ?? userInfo().username,
    message: 'User',
    placeholder: 'the name she logs in as',
    validate: value => value === undefined || value === ''
      ? 'A user is needed.'
      : undefined,
  }))
  const port = Number.parseInt(await context.ask(text({
    ...context.terminal,
    defaultValue: String(current?.port ?? 22),
    message: 'Port',
    validate: (value) => {
      const port = Number.parseInt(value ?? '', 10)
      return /^\d+$/.test(value ?? '') && port >= 1 && port <= 65_535
        ? undefined
        : 'A port is a number from 1 to 65535.'
    },
  })), 10)
  const identityFile = await context.ask(text({
    ...context.terminal,
    defaultValue: current?.identity_file,
    message: 'Identity file',
    placeholder: 'empty, so ssh uses its own keys',
  }))
  const cua = await context.ask(text({
    ...context.terminal,
    defaultValue: current?.cua,
    message: 'Command that starts cua-driver there',
    placeholder: 'empty for none, such as env DISPLAY=:0 cua-driver mcp',
  }))
  context.config.setOptions('shell-ssh', {
    ...(cua === ''
      ? {}
      : { cua }),
    host,
    ...(identityFile === ''
      ? {}
      : { identity_file: identityFile }),
    port,
    user,
  })
}
