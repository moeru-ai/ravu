import type { Writable } from 'node:stream'

import type { SetupCheck } from '@ravu/setup'

import type { ConfigFile, LoadedConfig, ModelConfig, RavuHome } from '../config'

import process from 'node:process'

import { existsSync, readFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'

import { log } from '@clack/prompts'
import { errorMessageFrom } from '@moeru/std/error'
import { withSpinner } from '@ravu/setup'
import { generateText } from '@xsai/text'

import { readCharacter } from '../character'
import { codexAuthPath, codexCliAuthPath, createLanguageModel, loadConfig, readCodexCliSignIn, readCodexSignIn } from '../config'
import { allPlugins, isEnabled } from '../plugins'
import { serviceUnitPath } from '../service'
import { check as checkBrowser, localShell } from './browser'
import { setupContext } from './step'

type Check
  = | { detail: string, fix: string, name: string, status: 'fail' }
    | { detail: string, name: string, status: 'pass' | 'skip' | 'warn' }

type Distribution = 'apt' | 'dnf' | 'pacman'

interface OperatingSystem {
  id: string
  like: string[]
  versionId: string
}

const readOperatingSystem = (): OperatingSystem => {
  const path = process.env.RAVU_OS_RELEASE ?? '/etc/os-release'
  const fields = new Map<string, string>()
  if (existsSync(path)) {
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      const match = /^([A-Z_]+)=(.*)$/.exec(line.trim())
      if (match === null)
        continue
      fields.set(match[1], match[2].replace(/^"(.*)"$/, '$1'))
    }
  }
  return {
    id: fields.get('ID') ?? '',
    like: (fields.get('ID_LIKE') ?? '').split(/\s+/).filter(Boolean),
    versionId: fields.get('VERSION_ID') ?? '',
  }
}

const distributionOf = (operatingSystem: OperatingSystem): Distribution | undefined => {
  const ids = [operatingSystem.id, ...operatingSystem.like]
  if (ids.some(id => id === 'debian' || id === 'ubuntu'))
    return 'apt'
  if (ids.includes('arch'))
    return 'pacman'
  if (ids.some(id => id === 'fedora' || id === 'rhel'))
    return 'dnf'
  return undefined
}

const installCommand = (distribution: Distribution | undefined, packages: string[]): string => {
  if (distribution === 'apt')
    return `sudo apt install -y ${packages.join(' ')}`
  if (distribution === 'pacman')
    return `sudo pacman -S --needed ${packages.join(' ')}`
  if (distribution === 'dnf')
    return `sudo dnf install -y ${packages.join(' ')}`
  return `install ${packages.join(' ')} with your package manager`
}

const toolCheck = (name: string, fix: string): Check => {
  const path = Bun.which(name, { PATH: process.env.PATH })
  return path === null
    ? {
        detail: 'not found',
        fix,
        name,
        status: 'fail',
      }
    : { detail: path, name, status: 'pass' }
}

const configCheck = (home: RavuHome): { check: Check, loaded?: LoadedConfig } => {
  const configPath = join(home.config, 'config.toml')
  try {
    const loaded = loadConfig(home)
    const character = readCharacter(home, loaded.config.character)
    return {
      check: { detail: `${configPath} and ${character.path}`, name: 'config', status: 'pass' },
      loaded,
    }
  }
  catch (error) {
    return {
      check: {
        detail: errorMessageFrom(error) ?? String(error),
        fix: `fix the config at ${configPath}, or choose a character with \`ravu character\``,
        name: 'config',
        status: 'fail',
      },
    }
  }
}

const modelFix = (model: ModelConfig, http: string): string => model.api === 'codex'
  ? 'run ravu setup'
  : http

const modelCheck = async (model: ModelConfig, name: string, http: string, home: RavuHome): Promise<Check> => {
  try {
    const result = await generateText(createLanguageModel(model, undefined, undefined, home.config), {
      input: [
        { content: 'Reply with OK.', role: 'user' },
      ],
      maxOutputTokens: 8,
      signal: AbortSignal.timeout(60_000),
    })
    const reply = result.text.trim()
    return {
      detail: reply === ''
        ? 'answered'
        : reply,
      name,
      status: 'pass',
    }
  }
  catch (error) {
    return {
      detail: errorMessageFrom(error) ?? String(error),
      fix: modelFix(model, http),
      name,
      status: 'fail',
    }
  }
}

const codexSignInCheck = (home: RavuHome): Check => {
  const path = codexAuthPath(home.config)
  try {
    if (readCodexSignIn(home.config) !== undefined)
      return { detail: path, name: 'codex sign-in', status: 'pass' }
    return readCodexCliSignIn() === undefined
      ? {
          detail: `nothing at ${path} or ${codexCliAuthPath()}`,
          fix: 'run ravu setup',
          name: 'codex sign-in',
          status: 'fail',
        }
      : {
          detail: codexCliAuthPath(),
          name: 'codex sign-in',
          status: 'pass',
        }
  }
  catch (error) {
    return {
      detail: errorMessageFrom(error) ?? String(error),
      fix: 'run ravu setup',
      name: 'codex sign-in',
      status: 'fail',
    }
  }
}

const serviceCheck = (): Check => {
  const unit = serviceUnitPath()
  if (!existsSync(unit))
    return { detail: 'not installed yet', name: 'service', status: 'skip' }
  const active = Bun.spawnSync([
    'systemctl',
    '--user',
    'is-active',
    'ravu',
  ], { env: process.env })
  if (active.exitCode !== 0) {
    return {
      detail: 'not running, see journalctl --user -u ravu',
      fix: 'systemctl --user enable --now ravu',
      name: 'service',
      status: 'fail',
    }
  }
  const user = userInfo().username
  const linger = Bun.spawnSync([
    'loginctl',
    'show-user',
    user,
    '--property=Linger',
  ], { env: process.env })
  if (linger.exitCode !== 0 || !linger.stdout.toString().includes('Linger=yes')) {
    return {
      detail: 'running, but linger is off',
      fix: `loginctl enable-linger ${user}`,
      name: 'service',
      status: 'fail',
    }
  }
  return { detail: 'running, with linger on', name: 'service', status: 'pass' }
}

const browserCheck = async (home: RavuHome, configured: ConfigFile['plugins'][string] | undefined): Promise<Check> => {
  if (!localShell(configured))
    return { detail: 'her shell is not local', name: 'browser', status: 'skip' }
  const { detail, fix, status } = await checkBrowser(home)
  return status === 'fail'
    ? {
        detail,
        fix: fix ?? 'run ravu setup',
        name: 'browser',
        status,
      }
    : { detail, name: 'browser', status }
}

const pluginChecks = async (home: RavuHome, loaded: LoadedConfig, output: Writable, fetch: typeof globalThis.fetch): Promise<Check[]> => {
  const checks: Check[] = []
  for (const plugin of allPlugins(home)) {
    if (plugin.setup === undefined)
      continue
    if (!isEnabled(plugin, loaded.config.plugins))
      continue
    const { check } = await plugin.setup()
    const result: SetupCheck = await withSpinner({ output }, `Checking ${plugin.name}`, async () => check(setupContext(home, {
      fetch,
      flags: {},
      force: false,
      terminal: { output },
    })))
    checks.push(result.status === 'fail'
      ? {
          detail: result.detail,
          fix: result.fix ?? `run ravu setup ${plugin.name}`,
          name: plugin.name,
          status: 'fail',
        }
      : {
          detail: result.detail,
          name: plugin.name,
          status: result.status,
        })
  }
  return checks
}

const modelChecks = async (home: RavuHome, loaded: LoadedConfig | undefined, output: Writable): Promise<Check[]> => {
  if (loaded === undefined) {
    return [
      {
        detail: 'the config and character did not load',
        fix: `fix the config at ${join(home.config, 'config.toml')}`,
        name: 'model',
        status: 'fail',
      },
    ]
  }
  const model = loaded.config.model
  if (model === undefined) {
    return [
      {
        detail: 'no model is set',
        fix: 'run ravu setup',
        name: 'model',
        status: 'fail',
      },
    ]
  }
  const checks: Check[] = []
  if ([model, ...loaded.config.fallbackModels].some(candidate => candidate.api === 'codex'))
    checks.push(codexSignInCheck(home))
  checks.push(await withSpinner({ output }, 'Asking the model', async () => modelCheck(model, 'model', 'check the model and model_provider in config.toml', home)))
  for (const [index, fallback] of loaded.config.fallbackModels.entries())
    checks.push(await withSpinner({ output }, `Asking model fallback ${index + 1} (${fallback.model})`, async () => modelCheck(fallback, `model fallback ${index + 1} (${fallback.model})`, 'check fallback_models in config.toml', home)))
  return checks
}

export const requiredToolChecks = (): Check[] => {
  const distribution = distributionOf(readOperatingSystem())
  return [
    toolCheck('git', installCommand(distribution, ['git'])),
    toolCheck('rg', installCommand(distribution, ['ripgrep'])),
    toolCheck('uv', 'curl -LsSf https://astral.sh/uv/install.sh | sh'),
  ]
}

export const doctor = async (home: RavuHome, output: Writable = process.stdout, fetch: typeof globalThis.fetch = globalThis.fetch): Promise<boolean> => {
  const { check: config, loaded } = configCheck(home)
  const checks: Check[] = [
    config,
    ...await modelChecks(home, loaded, output),
  ]
  if (loaded !== undefined) {
    checks.push(...await pluginChecks(home, loaded, output, fetch))
    checks.push(await browserCheck(home, loaded.config.plugins.shell))
  }
  checks.push(
    ...requiredToolChecks(),
    serviceCheck(),
  )

  for (const check of checks) {
    const line = `${check.name}: ${check.detail}`
    if (check.status === 'fail')
      log.error(`${line}\nfix: ${check.fix}`, { output })
    else if (check.status === 'warn')
      log.warn(line, { output })
    else if (check.status === 'skip')
      log.info(line, { output })
    else
      log.success(line, { output })
  }
  return checks.every(check => check.status !== 'fail')
}
