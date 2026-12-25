/* eslint-disable no-template-curly-in-string -- ${NAME} is the placeholder syntax */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { codexCliAuthPath } from '../src/config'
import { codexFetch, fakeExecutable, makeHome, removeHome, runRavu, writeCharacter, writeConfig, writeRavugramConfig } from './helpers'
import { createScriptedModel } from './model'

interface Tools {
  git?: boolean
  linger?: boolean
  rg?: boolean
  systemctl?: boolean
  uv?: boolean
}

const makeTools = (home: string, tools: Tools = {}): string => {
  const bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  for (const [name, present] of [
    ['git', tools.git ?? true],
    ['rg', tools.rg ?? true],
    ['uv', tools.uv ?? true],
  ] as const) {
    if (present)
      fakeExecutable(join(bin, name), 'exit 0')
  }
  const systemctlExit = tools.systemctl === false
    ? 1
    : 0
  const lingerValue = tools.linger === false
    ? 'no'
    : 'yes'
  fakeExecutable(join(bin, 'systemctl'), `exit ${systemctlExit}`)
  fakeExecutable(join(bin, 'loginctl'), `echo Linger=${lingerValue}`)
  return bin
}

const writeOperatingSystem = (home: string, id: string, versionId = ''): string => {
  const path = join(home, 'os-release')
  const version = versionId === ''
    ? ''
    : `VERSION_ID="${versionId}"\n`
  writeFileSync(path, `ID=${id}\n${version}`)
  return path
}

const runDoctor = async (home: string, bin: string, osRelease: string, overrides: Record<string, string | undefined> = {}, preload?: string) =>
  runRavu(home, ['doctor'], {
    PATH: bin,
    RAVU_OS_RELEASE: osRelease,
    XDG_CONFIG_HOME: join(home, 'xdg'),
    ...overrides,
  }, preload)

const createTelegramFake = (options: { ok?: boolean } = {}) => {
  const tokens: string[] = []
  const server = Bun.serve({
    fetch: (request) => {
      const match = /^\/bot([^/]+)\/getMe$/.exec(new URL(request.url).pathname)
      if (match === null)
        return new Response('not found', { status: 404 })
      tokens.push(match[1])
      return options.ok === false
        ? Response.json({ description: 'Unauthorized', error_code: 401, ok: false }, { status: 401 })
        : Response.json({
            ok: true,
            result: { username: 'ravu_test_bot' },
          })
    },
    port: 0,
  })
  return {
    apiRoot: server.url.origin,
    server,
    tokens,
  }
}

const writeSecrets = (home: string, contents: string, mode = 0o600): string => {
  const path = join(home, 'secrets.env')
  writeFileSync(path, contents)
  chmodSync(path, mode)
  return path
}

describe.concurrent('secrets.env', () => {
  it('makes serve refuse a secrets file whose mode is not 600', async () => {
    const home = makeHome()
    try {
      writeConfig(home, {
        model: {
          apiKey: 'test-key',
          baseURL: 'http://127.0.0.1:1/v1/',
          model: 'scripted',
        },
        plugins: { telegram: false },
      })
      const secrets = writeSecrets(home, 'TELEGRAM_BOT_TOKEN=test-token\n', 0o644)

      const result = await runRavu(home, ['serve'])

      expect(result.code).not.toBe(0)
      expect(result.stderr).toContain(`The secrets file ${secrets} has mode 644, but it must be 600. Run "chmod 600 ${secrets}".`)
    }
    finally {
      removeHome(home)
    }
  })

  it('reports the lines of a secrets file that is not NAME=value', async () => {
    const home = makeHome()
    try {
      writeConfig(home, {})
      writeSecrets(home, 'TELEGRAM_BOT_TOKEN=test-token\nthis is not a line\n')

      const result = await runRavu(home, ['serve'])

      expect(result.code).not.toBe(0)
      expect(result.stderr).toContain('Invalid line 2 in')
      expect(result.stderr).toContain('expected NAME=value')
    }
    finally {
      removeHome(home)
    }
  })
})

describe.concurrent('ravu doctor', () => {
  it('fills placeholders from a mode-600 secrets.env before the environment', async () => {
    const home = makeHome()
    const telegram = createTelegramFake()
    const model = createScriptedModel([
      { text: 'OK' },
    ])
    try {
      const bin = makeTools(home)
      const osRelease = writeOperatingSystem(home, 'arch')
      writeCharacter(home)
      writeRavugramConfig(home, telegram.apiRoot)
      writeSecrets(home, 'RAVU_TEST_MODEL_KEY=from-secrets\nTELEGRAM_BOT_TOKEN=from-secrets-token\n')
      writeConfig(home, {
        model: {
          apiKey: '${RAVU_TEST_MODEL_KEY}',
          baseURL: `${model.url.origin}/v1/`,
          model: 'scripted',
        },
        plugins: { 'stt': false, 'tts': false, 'web-search': false },
      })

      const result = await runDoctor(home, bin, osRelease, {
        RAVU_TEST_MODEL_KEY: 'from-environment',
        TELEGRAM_BOT_TOKEN: 'from-environment-token',
      })

      expect(result.code, result.stderr).toBe(0)
      expect(result.stdout).toContain('◆  config:')
      expect(result.stdout).toContain('◆  model: OK')
      expect(result.stdout).toContain('◆  telegram: @ravu_test_bot')
      expect(result.stdout).toContain('◆  git:')
      expect(result.stdout).toContain('◆  rg:')
      expect(result.stdout).toContain('◆  uv:')
      expect(result.stdout).toContain('●  service: not installed yet')
      expect(model.requestHeaders[0]?.get('authorization')).toBe('Bearer from-secrets')
      expect(telegram.tokens).toEqual(['from-secrets-token'])
    }
    finally {
      await model.server.stop(true)
      await telegram.server.stop(true)
      removeHome(home)
    }
  })

  it('checks every fallback model like the main one', async () => {
    const home = makeHome()
    const telegram = createTelegramFake()
    const model = createScriptedModel([
      { text: 'OK' },
    ])
    const answer = createScriptedModel([
      { text: 'OK' },
    ])
    const broken = createScriptedModel([
      { failure: 401 },
    ])
    try {
      const bin = makeTools(home)
      const osRelease = writeOperatingSystem(home, 'arch')
      writeCharacter(home)
      writeRavugramConfig(home, telegram.apiRoot)
      writeSecrets(home, 'TELEGRAM_BOT_TOKEN=test-token\n')
      writeConfig(home, {
        fallbackModels: [
          { apiKey: 'test-key', baseURL: `${answer.url.origin}/v1/`, model: 'answer' },
          { apiKey: 'bad-key', baseURL: `${broken.url.origin}/v1/`, model: 'broken' },
        ],
        model: {
          apiKey: 'test-key',
          baseURL: `${model.url.origin}/v1/`,
          model: 'scripted',
        },
      })

      const result = await runDoctor(home, bin, osRelease)

      expect(result.code).not.toBe(0)
      expect(result.stdout).toContain('◆  model: OK')
      expect(result.stdout).toContain('◆  model fallback 1 (answer): OK')
      expect(result.stdout).toContain('■  model fallback 2 (broken):')
      expect(result.stdout).toContain('fix: check fallback_models in config.toml')
    }
    finally {
      await model.server.stop(true)
      await answer.server.stop(true)
      await broken.server.stop(true)
      await telegram.server.stop(true)
      removeHome(home)
    }
  })

  it('prints every failing check with the apt and AppArmor fixes on Ubuntu 24.04', async () => {
    const home = makeHome()
    const telegram = createTelegramFake({ ok: false })
    const model = createScriptedModel([
      { failure: 500 },
    ])
    try {
      const bin = makeTools(home, {
        git: false,
        linger: false,
        rg: false,
        systemctl: false,
        uv: false,
      })
      const osRelease = writeOperatingSystem(home, 'ubuntu', '24.04')
      writeCharacter(home)
      writeRavugramConfig(home, telegram.apiRoot)
      writeSecrets(home, 'TELEGRAM_BOT_TOKEN=bad-token\n')
      writeConfig(home, {
        model: {
          apiKey: 'bad-key',
          baseURL: `${model.url.origin}/v1/`,
          model: 'scripted',
        },
      })

      const result = await runDoctor(home, bin, osRelease)

      expect(result.code).not.toBe(0)
      expect(result.stdout).toContain('■  model:')
      expect(result.stdout).toContain('■  telegram: Unauthorized')
      expect(result.stdout).toContain('■  git: not found')
      expect(result.stdout).toContain('fix: sudo apt install -y git')
      expect(result.stdout).toContain('■  rg: not found')
      expect(result.stdout).toContain('fix: sudo apt install -y ripgrep')
      expect(result.stdout).toContain('■  uv: not found')
      expect(result.stdout).toContain('fix: curl -LsSf https://astral.sh/uv/install.sh | sh')
      expect(result.stdout).toContain('●  service: not installed yet')
    }
    finally {
      await model.server.stop(true)
      await telegram.server.stop(true)
      removeHome(home)
    }
  })

  it.each([
    ['arch', 'sudo pacman -S --needed ripgrep'],
    ['fedora', 'sudo dnf install -y ripgrep'],
  ])('names the %s install command when a tool is missing', async (id, fix) => {
    const home = makeHome()
    const telegram = createTelegramFake()
    const model = createScriptedModel([
      { text: 'OK' },
    ])
    try {
      const bin = makeTools(home, { rg: false })
      const osRelease = writeOperatingSystem(home, id)
      writeCharacter(home)
      writeRavugramConfig(home, telegram.apiRoot)
      writeSecrets(home, 'TELEGRAM_BOT_TOKEN=test-token\n')
      writeConfig(home, {
        model: {
          apiKey: 'test-key',
          baseURL: `${model.url.origin}/v1/`,
          model: 'scripted',
        },
      })

      const result = await runDoctor(home, bin, osRelease)

      expect(result.code).not.toBe(0)
      expect(result.stdout).toContain('■  rg: not found')
      expect(result.stdout).toContain(`fix: ${fix}`)
    }
    finally {
      await model.server.stop(true)
      await telegram.server.stop(true)
      removeHome(home)
    }
  })

  it('fails the config check when no character is chosen', async () => {
    const home = makeHome()
    try {
      const bin = makeTools(home)
      const osRelease = writeOperatingSystem(home, 'arch')
      writeConfig(home, {})

      const result = await runDoctor(home, bin, osRelease)

      expect(result.code).not.toBe(0)
      expect(result.stdout).toContain('■  config: No character is chosen. Run `ravu character`.')
      expect(result.stdout).toContain(`fix: fix the config at ${join(home, 'config.toml')}, or choose a character with \`ravu character\``)
      expect(result.stdout).toContain('■  model: the config and character did not load')
    }
    finally {
      removeHome(home)
    }
  })

  it('asks for ravu setup when no model is set', async () => {
    const home = makeHome()
    try {
      const bin = makeTools(home)
      const osRelease = writeOperatingSystem(home, 'arch')
      writeCharacter(home)
      writeConfig(home, {})

      const result = await runDoctor(home, bin, osRelease)

      expect(result.code).not.toBe(0)
      expect(result.stdout).toContain('■  model: no model is set')
      expect(result.stdout).toContain('fix: run ravu setup')
    }
    finally {
      removeHome(home)
    }
  })

  it('checks that the service runs and that linger is on once the unit exists', async () => {
    const home = makeHome()
    const telegram = createTelegramFake()
    const model = createScriptedModel([
      { text: 'OK' },
      { text: 'OK' },
      { text: 'OK' },
    ])
    try {
      mkdirSync(join(home, 'xdg', 'systemd', 'user'), { recursive: true })
      writeFileSync(join(home, 'xdg', 'systemd', 'user', 'ravu.service'), '[Service]\n')
      const osRelease = writeOperatingSystem(home, 'arch')
      writeCharacter(home)
      writeRavugramConfig(home, telegram.apiRoot)
      writeSecrets(home, 'TELEGRAM_BOT_TOKEN=test-token\n')
      writeConfig(home, {
        model: {
          apiKey: 'test-key',
          baseURL: `${model.url.origin}/v1/`,
          model: 'scripted',
        },
        plugins: { 'stt': false, 'tts': false, 'web-search': false },
      })

      const stopped = await runDoctor(home, makeTools(home, { systemctl: false }), osRelease)
      expect(stopped.code).not.toBe(0)
      expect(stopped.stdout).toContain('■  service: not running')
      expect(stopped.stdout).toContain('journalctl --user -u ravu')
      expect(stopped.stdout).toContain('fix: systemctl --user enable --now ravu')

      const noLinger = await runDoctor(home, makeTools(home, { linger: false }), osRelease)
      expect(noLinger.code).not.toBe(0)
      expect(noLinger.stdout).toContain('■  service: running, but linger is off')
      expect(noLinger.stdout).toContain(`fix: loginctl enable-linger ${userInfo().username}`)

      const running = await runDoctor(home, makeTools(home), osRelease)
      expect(running.code, running.stderr).toBe(0)
      expect(running.stdout).toContain('◆  service: running, with linger on')
    }
    finally {
      await model.server.stop(true)
      await telegram.server.stop(true)
      removeHome(home)
    }
  })
})

describe.concurrent('ravu doctor with a Codex model', () => {
  it('reports the sign-in and the answer of the model, and asks for setup when there is none', async () => {
    const home = makeHome()
    const telegram = createTelegramFake()
    try {
      const bin = makeTools(home)
      const osRelease = writeOperatingSystem(home, 'arch')
      writeCharacter(home)
      writeRavugramConfig(home, telegram.apiRoot)
      writeSecrets(home, 'TELEGRAM_BOT_TOKEN=test-token\n')
      writeConfig(home, {
        model: { api: 'codex', model: 'gpt-6-luna' },
        plugins: { 'stt': false, 'tts': false, 'web-search': false },
      })
      const authPath = join(home, 'codex-auth.json')

      const missing = await runDoctor(home, bin, osRelease, {}, codexFetch)

      expect(missing.code).not.toBe(0)
      expect(missing.stdout).toContain(`■  codex sign-in: nothing at ${authPath}`)
      expect(missing.stdout).toContain('fix: run ravu setup')
      expect(missing.stdout).toContain(`■  model: There is no Codex sign-in at ${authPath} or ${codexCliAuthPath()}. Run "ravu setup".`)

      writeFileSync(authPath, JSON.stringify({
        access: 'access-1',
        accountId: 'account-test',
        expires: Date.now() + 3_600_000,
        refresh: 'refresh-1',
        sessionId: 'session-1',
      }))
      const signedIn = await runDoctor(home, bin, osRelease, {}, codexFetch)

      expect(signedIn.code, signedIn.stderr).toBe(0)
      expect(signedIn.stdout).toContain(`◆  codex sign-in: ${authPath}`)
      expect(signedIn.stdout).toContain('◆  model: OK')
    }
    finally {
      await telegram.server.stop(true)
      removeHome(home)
    }
  })
})

describe.concurrent('ravu doctor with her shell over ssh', () => {
  it('checks that the ssh command answers the host in config.toml', async () => {
    const home = makeHome()
    const telegram = createTelegramFake()
    const model = createScriptedModel([
      { text: 'OK' },
      { text: 'OK' },
      { text: 'OK' },
    ])
    try {
      const bin = makeTools(home)
      const osRelease = writeOperatingSystem(home, 'arch')
      writeCharacter(home)
      writeRavugramConfig(home, telegram.apiRoot)
      writeSecrets(home, 'TELEGRAM_BOT_TOKEN=test-token\n')
      writeConfig(home, {
        model: {
          apiKey: 'test-key',
          baseURL: `${model.url.origin}/v1/`,
          model: 'scripted',
        },
        plugins: {
          'shell': { backend: 'ssh' },
          'shell-local': false,
          'shell-ssh': {
            host: 'her.example.com',
            port: 2222,
            user: 'her',
          },
          'stt': false,
          'tts': false,
          'web-search': false,
        },
      })

      const missing = await runDoctor(home, bin, osRelease)
      expect(missing.code).not.toBe(0)
      expect(missing.stdout).toContain('■  shell-ssh: not found')
      expect(missing.stdout).toContain('fix: install an OpenSSH client and put the ssh command in PATH')

      fakeExecutable(join(bin, 'ssh'), 'echo ok')
      const answered = await runDoctor(home, bin, osRelease)
      expect(answered.code, answered.stderr).toBe(0)
      expect(answered.stdout).toContain('◆  shell-ssh: her@her.example.com answers')

      fakeExecutable(join(bin, 'ssh'), 'echo "Connection refused" >&2; exit 255')
      const refused = await runDoctor(home, bin, osRelease)
      expect(refused.code).not.toBe(0)
      expect(refused.stdout).toContain('■  shell-ssh: Connection refused')
      expect(refused.stdout).toContain('fix: check that her.example.com is up')
    }
    finally {
      await model.server.stop(true)
      await telegram.server.stop(true)
      removeHome(home)
    }
  })
})

describe.concurrent('ravu doctor with her browser', () => {
  const writeBrowser = (home: string, config: Record<string, unknown>): void => {
    writeFileSync(join(home, 'agent-browser.json'), JSON.stringify(config))
  }

  const writeLocalHome = (home: string, botApiRoot: string, modelOrigin: string, plugins: Record<string, unknown> = {}): void => {
    writeCharacter(home)
    writeRavugramConfig(home, botApiRoot)
    writeSecrets(home, 'TELEGRAM_BOT_TOKEN=test-token\n')
    writeConfig(home, {
      model: {
        apiKey: 'test-key',
        baseURL: `${modelOrigin}/v1/`,
        model: 'scripted',
      },
      plugins: {
        'stt': false,
        'tts': false,
        'web-search': false,
        ...plugins,
      },
    })
  }

  it('reports agent-browser and the source when her shell is local', async () => {
    const home = makeHome()
    const telegram = createTelegramFake()
    const model = createScriptedModel([
      { text: 'OK' },
    ])
    try {
      const bin = makeTools(home)
      fakeExecutable(join(bin, 'agent-browser'), 'exit 0')
      const osRelease = writeOperatingSystem(home, 'arch')
      writeLocalHome(home, telegram.apiRoot, model.url.origin, {})
      mkdirSync(join(home, '.agents', 'skills', 'agent-browser'), { recursive: true })
      writeFileSync(join(home, '.agents', 'skills', 'agent-browser', 'SKILL.md'), '---\nname: agent-browser\ndescription: Browser automation.\n---\n')
      writeBrowser(home, {
        headed: true,
        profile: join(home, 'browser', 'profile'),
      })

      const result = await runDoctor(home, bin, osRelease)

      expect(result.code, result.stderr).toBe(0)
      expect(result.stdout).toContain('◆  browser: her own profile')
    }
    finally {
      await model.server.stop(true)
      await telegram.server.stop(true)
      removeHome(home)
    }
  })

  it('fails when a source is set but agent-browser is missing', async () => {
    const home = makeHome()
    const telegram = createTelegramFake()
    const model = createScriptedModel([
      { text: 'OK' },
    ])
    try {
      const bin = makeTools(home)
      const osRelease = writeOperatingSystem(home, 'arch')
      writeLocalHome(home, telegram.apiRoot, model.url.origin, {})
      writeBrowser(home, { cdp: 'ws://127.0.0.1:9222' })

      const result = await runDoctor(home, bin, osRelease)

      expect(result.code).not.toBe(0)
      expect(result.stdout).toContain('■  browser: agent-browser is not installed')
      expect(result.stdout).toContain('fix: run ravu setup')
    }
    finally {
      await model.server.stop(true)
      await telegram.server.stop(true)
      removeHome(home)
    }
  })

  it('asks for setup when her shell is local and no browser is chosen', async () => {
    const home = makeHome()
    const telegram = createTelegramFake()
    const model = createScriptedModel([
      { text: 'OK' },
    ])
    try {
      const bin = makeTools(home)
      const osRelease = writeOperatingSystem(home, 'arch')
      writeLocalHome(home, telegram.apiRoot, model.url.origin, {})

      const result = await runDoctor(home, bin, osRelease)

      expect(result.code, result.stderr).toBe(0)
      expect(result.stdout).toContain('browser: no browser chosen')
    }
    finally {
      await model.server.stop(true)
      await telegram.server.stop(true)
      removeHome(home)
    }
  })

  it('skips the browser when her shell is not local', async () => {
    const home = makeHome()
    const telegram = createTelegramFake()
    const model = createScriptedModel([
      { text: 'OK' },
    ])
    try {
      const bin = makeTools(home)
      fakeExecutable(join(bin, 'ssh'), 'echo ok')
      const osRelease = writeOperatingSystem(home, 'arch')
      writeLocalHome(home, telegram.apiRoot, model.url.origin, {
        'shell': { backend: 'ssh' },
        'shell-local': false,
        'shell-ssh': {
          host: 'her.example.com',
          port: 2222,
          user: 'her',
        },
      })

      const result = await runDoctor(home, bin, osRelease)

      expect(result.stdout).toContain('●  browser: her shell is not local')
    }
    finally {
      await model.server.stop(true)
      await telegram.server.stop(true)
      removeHome(home)
    }
  })
})
