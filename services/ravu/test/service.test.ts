import process from 'node:process'

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { cliEntry, fakeExecutable, makeHome, removeHome, runRavu } from './helpers'

interface ServiceTools {
  bin: string
  calls: () => string
}

const makeServiceTools = (home: string, linger = true): ServiceTools => {
  const bin = join(home, 'bin')
  const calls = join(home, 'calls.log')
  mkdirSync(bin, { recursive: true })
  fakeExecutable(join(bin, 'systemctl'), `echo "systemctl $@" >> "${calls}"`)
  fakeExecutable(join(bin, 'loginctl'), `echo "loginctl $@" >> "${calls}"\necho Linger=${linger ? 'yes' : 'no'}`)
  return {
    bin,
    calls: () => existsSync(calls)
      ? readFileSync(calls, 'utf8')
      : '',
  }
}

const unitPath = (home: string): string => join(home, 'xdg', 'systemd', 'user', 'ravu.service')

const runService = async (home: string, bin: string, action: string): Promise<{ code: number, stderr: string, stdout: string }> =>
  runRavu(home, ['service', action], {
    PATH: bin,
    XDG_CONFIG_HOME: join(home, 'xdg'),
  })

describe('ravu service', () => {
  it('writes a unit that runs the program it was installed as, with the PATH it was installed from', async () => {
    const home = makeHome()
    try {
      const tools = makeServiceTools(home)

      const result = await runService(home, tools.bin, 'install')

      expect(result.code, result.stderr).toBe(0)
      const unit = readFileSync(unitPath(home), 'utf8')
      expect(unit).toContain(`ExecStart="${process.execPath}" "${cliEntry}" "serve"`)
      expect(unit).toContain(`Environment="PATH=${dirname(process.execPath)}:${tools.bin}:/usr/local/bin:/usr/bin:/bin"`)
      expect(unit).toContain(`Environment="RAVU_HOME=${home}"`)
      expect(unit).toContain('Restart=on-failure')
      expect(unit).toContain('WantedBy=default.target')
    }
    finally {
      removeHome(home)
    }
  })

  it('quotes a home path with spaces in the unit', async () => {
    const home = makeHome()
    try {
      const tools = makeServiceTools(home)
      const spaced = join(home, 'home with space')
      mkdirSync(spaced, { recursive: true })

      const result = await runRavu(spaced, ['service', 'install'], {
        PATH: tools.bin,
        RAVU_HOME: spaced,
        XDG_CONFIG_HOME: join(spaced, 'xdg'),
      })

      expect(result.code, result.stderr).toBe(0)
      const unit = readFileSync(join(spaced, 'xdg', 'systemd', 'user', 'ravu.service'), 'utf8')
      expect(unit).toContain(`ExecStart="${process.execPath}" "${cliEntry}" "serve"`)
      expect(unit).toContain(`Environment="RAVU_HOME=${spaced}"`)
    }
    finally {
      removeHome(home)
    }
  })

  it('enables and starts the unit, and names the log command', async () => {
    const home = makeHome()
    try {
      const tools = makeServiceTools(home)

      const result = await runService(home, tools.bin, 'install')

      expect(result.code, result.stderr).toBe(0)
      expect(tools.calls()).toContain('systemctl --user daemon-reload')
      expect(tools.calls()).toContain('systemctl --user enable --now ravu')
      expect(result.stdout).toContain('journalctl --user -u ravu')
    }
    finally {
      removeHome(home)
    }
  })

  it('prints the linger command when linger is off', async () => {
    const home = makeHome()
    try {
      const tools = makeServiceTools(home, false)

      const result = await runService(home, tools.bin, 'install')

      expect(result.code, result.stderr).toBe(0)
      expect(tools.calls()).toContain(`loginctl show-user ${userInfo().username}`)
      expect(result.stdout).toContain(`loginctl enable-linger ${userInfo().username}`)
    }
    finally {
      removeHome(home)
    }
  })

  it('says nothing about linger when it is on', async () => {
    const home = makeHome()
    try {
      const tools = makeServiceTools(home)

      const result = await runService(home, tools.bin, 'install')

      expect(result.code, result.stderr).toBe(0)
      expect(result.stdout).not.toContain('enable-linger')
    }
    finally {
      removeHome(home)
    }
  })

  it('stops, disables and removes the unit', async () => {
    const home = makeHome()
    try {
      const tools = makeServiceTools(home)
      await runService(home, tools.bin, 'install')

      const result = await runService(home, tools.bin, 'uninstall')

      expect(result.code, result.stderr).toBe(0)
      expect(tools.calls()).toContain('systemctl --user stop ravu')
      expect(tools.calls()).toContain('systemctl --user disable ravu')
      expect(existsSync(unitPath(home))).toBe(false)
    }
    finally {
      removeHome(home)
    }
  })
})
