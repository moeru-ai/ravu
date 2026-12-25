import type { SetupCheck, SetupContext } from '@ravu/setup'

import type { ConfigFile, RavuHome } from '../config'

import process from 'node:process'

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

import { log, select, text } from '@clack/prompts'

import { writeFileAtomic } from '../atomic'
import { agentBrowserConfigPath } from '../config'
import { addSkills } from '../skills'

type Source = 'cdp' | 'chrome' | 'none' | 'profile'

const profileDirectory = (home: RavuHome): string => join(home.data, 'browser', 'profile')

const skillPath = (home: RavuHome): string => join(home.config, '.agents', 'skills', 'agent-browser', 'SKILL.md')

const readBrowserConfig = (home: RavuHome): Record<string, unknown> | undefined => {
  const path = agentBrowserConfigPath(home.config)
  if (!existsSync(path))
    return undefined
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
}

const sourceOf = (config: Record<string, unknown>): Source => {
  const { cdp, profile } = config
  if (typeof profile === 'string') {
    return isAbsolute(profile)
      ? 'profile'
      : 'chrome'
  }
  return typeof cdp === 'string'
    ? 'cdp'
    : 'none'
}

const sourceText = (config: Record<string, unknown>, source: Exclude<Source, 'none'>): string => {
  if (source === 'profile')
    return 'her own profile'
  return source === 'chrome'
    ? `a copy of your Chrome profile (${String(config.profile)})`
    : `CDP ${String(config.cdp)}`
}

export const localShell = (configured: ConfigFile['plugins'][string] | undefined): boolean => {
  if (configured === false)
    return false
  if (typeof configured === 'object' && configured.enabled === false)
    return false
  if (typeof configured !== 'object')
    return true
  return configured.backend === undefined || configured.backend === 'local'
}

const run = (argv: string[]): void => {
  const result = Bun.spawnSync(argv, {
    env: process.env,
    stderr: 'pipe',
    stdout: 'pipe',
  })
  if (result.exitCode !== 0) {
    const command = argv.join(' ')
    const detail = result.stderr.toString().trim()
    throw new Error(detail === ''
      ? `${command} failed`
      : `${command} failed: ${detail}`)
  }
}

const hasAgentBrowser = (): boolean => Bun.which('agent-browser', { PATH: process.env.PATH }) !== null

const canInstallAgentBrowser = (): boolean => hasAgentBrowser() || Bun.which('npm', { PATH: process.env.PATH }) !== null

export const installAgentBrowserSkill = async (home: RavuHome, context: SetupContext): Promise<void> => {
  if (existsSync(skillPath(home)))
    return
  await context.withSpinner('Installing the agent-browser skill', async () => {
    await addSkills(home.config, 'vercel-labs/agent-browser', 'skill', ['agent-browser'])
  })
}

export const check = async (home: RavuHome): Promise<SetupCheck> => {
  const config = readBrowserConfig(home)
  if (config === undefined)
    return { detail: 'no browser chosen', fix: 'run ravu setup', status: 'warn' }
  const source = sourceOf(config)
  if (source === 'none')
    return { detail: 'no browser', status: 'pass' }
  if (!hasAgentBrowser())
    return { detail: 'agent-browser is not installed', fix: 'run ravu setup', status: 'fail' }
  if (!existsSync(skillPath(home)))
    return { detail: 'the agent-browser skill is not installed', fix: 'run ravu setup', status: 'fail' }
  return {
    detail: sourceText(config, source),
    status: 'pass',
  }
}

const installAgentBrowser = async (context: SetupContext): Promise<boolean> => {
  if (hasAgentBrowser())
    return true
  try {
    await context.withSpinner('Installing agent-browser', async () => {
      run([
        'npm',
        'install',
        '-g',
        'agent-browser',
      ])
    })
    return true
  }
  catch (error) {
    const detail = error instanceof Error
      ? error.message
      : String(error)
    log.warn(`Could not install agent-browser (${detail}). Skipping browser setup; install it yourself or run \`ravu setup\` again later.`, { output: context.terminal.output })
    return false
  }
}

export const step = async (context: SetupContext): Promise<void> => {
  const { home } = context
  const config = readBrowserConfig(home)
  const write = (value: Record<string, unknown>): void => {
    mkdirSync(home.config, { recursive: true })
    writeFileAtomic(agentBrowserConfigPath(home.config), `${JSON.stringify(value, null, 2)}\n`)
  }

  const source = await context.ask(select<Source>({
    ...context.terminal,
    initialValue: config === undefined
      ? 'none'
      : sourceOf(config),
    message: 'Her browser',
    options: [
      { label: 'no browser', value: 'none' },
      { hint: 'a window on your desktop whose logins survive a restart', label: 'her own profile', value: 'profile' },
      { hint: 'a copy of your Chrome profile, so every page she opens can use your logins', label: 'a copy of your Chrome profile', value: 'chrome' },
      { hint: 'a self-hosted or cloud browser', label: 'a CDP address', value: 'cdp' },
    ],
  }))

  if (source === 'none') {
    write({})
    return
  }

  if (!canInstallAgentBrowser())
    throw new Error('agent-browser needs npm to install. Install Node.js with npm, or choose no browser.')

  if (source === 'chrome') {
    log.info('agent-browser copies this profile to a temporary directory on each launch, so it never changes the original. Every page she opens can use your logins. Close Chrome before she launches it on Windows.', { output: context.terminal.output })
    const name = await context.ask(text({
      ...context.terminal,
      defaultValue: typeof config?.profile === 'string' && !isAbsolute(config.profile)
        ? config.profile
        : 'Default',
      message: 'Chrome profile',
      placeholder: 'Default',
      validate: value => value === undefined || value.trim() === ''
        ? 'A profile name is needed.'
        : undefined,
    }))
    write({
      profile: name.trim(),
    })
  }

  if (source === 'cdp') {
    const currentAddress = typeof config?.cdp === 'string'
      ? config.cdp
      : undefined
    const address = await context.ask(text({
      ...context.terminal,
      ...(currentAddress !== undefined && { defaultValue: currentAddress, placeholder: currentAddress }),
      message: 'CDP address',
      validate: value => value === undefined || value.trim() === ''
        ? 'An address is needed.'
        : undefined,
    }))
    write({
      cdp: address.trim(),
    })
  }

  if (!await installAgentBrowser(context)) {
    write({})
    return
  }

  if (source === 'profile') {
    await context.withSpinner('Installing her browser', async () => {
      run(['agent-browser', 'install'])
    })
    mkdirSync(profileDirectory(home), { recursive: true })
    write({
      headed: true,
      profile: profileDirectory(home),
    })
  }

  await installAgentBrowserSkill(home, context)
}
