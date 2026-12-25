import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect, inject, it } from 'vitest'

import ravuPackage from '../package.json' with { type: 'json' }

import { executeRavu, makeHome, removeHome, writeConfig } from './helpers'

const repositoryRoot = join(import.meta.dirname, '../../..')

it('prints the package version from source and omits sim from help', async () => {
  const home = makeHome()
  try {
    const result = await executeRavu(home, ['--version'])
    expect(result.code).toBe(0)
    expect(result.stdout.trim().split(/\s+/)[0]).toBe(`ravu/${ravuPackage.version}`)

    const help = await executeRavu(home, ['--help'])
    expect(help.code).toBe(0)
    expect(help.stdout).not.toMatch(/^ {2}sim\b/m)

    const sim = await executeRavu(home, ['sim'])
    expect(sim.code).not.toBe(0)
  }
  finally {
    removeHome(home)
  }
})

it('prints the version and ignores .env and bunfig.toml as a compiled binary', async () => {
  const home = makeHome()
  const binary = inject('ravuBinary')
  const working = join(home, 'working')
  const decoy = join(home, 'decoy')
  const marker = join(home, 'preload-marker')
  try {
    mkdirSync(working)
    mkdirSync(decoy)
    writeConfig(decoy, {
      plugins: { shell: false },
    })
    writeFileSync(join(working, '.env'), `RAVU_HOME=${decoy}\n`)
    writeFileSync(join(working, 'bunfig.toml'), 'preload = ["./preload.js"]\n')
    writeFileSync(join(working, 'preload.js'), `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'loaded')\n`)

    const env: Record<string, string | undefined> = {
      ...process.env,
      HOME: home,
      TMPDIR: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_DATA_HOME: join(home, '.local', 'share'),
    }
    delete env.RAVU_HOME

    const version = Bun.spawn([binary, '--version'], {
      cwd: working,
      env,
      stderr: 'pipe',
      stdout: 'pipe',
    })
    const [versionStdout, versionStderr] = await Promise.all([
      new Response(version.stdout).text(),
      new Response(version.stderr).text(),
    ])
    expect(await version.exited, versionStderr).toBe(0)
    expect(versionStdout.trim().split(/\s+/)[0]).toBe(`ravu/${ravuPackage.version}`)

    const listed = Bun.spawn([binary, 'plugin', 'list'], {
      cwd: working,
      env,
      stderr: 'pipe',
      stdout: 'pipe',
    })
    const [stdout, stderr] = await Promise.all([
      new Response(listed.stdout).text(),
      new Response(listed.stderr).text(),
    ])
    expect(await listed.exited, stderr).toBe(0)
    expect(stdout).toContain('shell\tbuilt-in\tenabled')
    expect(existsSync(marker)).toBe(false)

    const binaryHelp = Bun.spawn([binary, '--help'], {
      cwd: working,
      env,
      stderr: 'pipe',
      stdout: 'pipe',
    })
    const helpStdout = await new Response(binaryHelp.stdout).text()
    expect(await binaryHelp.exited).toBe(0)
    expect(helpStdout).not.toMatch(/^ {2}sim\b/m)
  }
  finally {
    removeHome(home)
  }
})

it('builds the release binary with dotenv and bunfig autoload off', () => {
  const rootPackage = JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>
  }
  expect(rootPackage.scripts['build:binary']).toContain('--no-compile-autoload-dotenv')
  expect(rootPackage.scripts['build:binary']).toContain('--no-compile-autoload-bunfig')
})
