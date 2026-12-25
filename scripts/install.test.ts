import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, expect, it } from 'bun:test'

const installScript = join(import.meta.dir, 'install.sh')
const root = mkdtempSync(join(tmpdir(), 'ravu-install-test-'))

afterAll(() => {
  rmSync(root, { force: true, recursive: true })
})

interface Case {
  bin: string
  home: string
  installDir: string
  releases: string
}

const makeCase = (os = 'Linux', arch = 'x86_64'): Case => {
  const dir = mkdtempSync(join(root, 'case-'))
  const bin = join(dir, 'bin')
  const home = join(dir, 'home')
  const installDir = join(home, '.local', 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'uname'), `#!/bin/sh
if [ "$1" = -s ]; then printf '%s\\n' '${os}'; else printf '%s\\n' '${arch}'; fi
`, { mode: 0o755 })
  return {
    bin,
    home,
    installDir,
    releases: join(dir, 'releases'),
  }
}

const runInstall = (
  testCase: Case,
  options: { installDir?: string, path?: string, version?: string } = {},
): { code: number, stderr: string, stdout: string } => {
  const result = Bun.spawnSync(['sh', installScript], {
    env: {
      ...process.env,
      HOME: testCase.home,
      PATH: options.path ?? `${testCase.bin}:${process.env.PATH}`,
      RAVU_HOME: '',
      RAVU_INSTALL_DIR: options.installDir ?? '',
      RAVU_RELEASE_URL: `file://${testCase.releases}`,
      RAVU_VERSION: options.version ?? '',
      XDG_CONFIG_HOME: '',
    },
  })
  return {
    code: result.exitCode ?? -1,
    stderr: result.stderr.toString(),
    stdout: result.stdout.toString(),
  }
}

const writeRelease = (dir: string, version: string): void => {
  const stage = mkdtempSync(join(root, 'stage-'))
  writeFileSync(join(stage, 'ravu'), `#!/bin/sh
printf 'ravu/${version}\\n'
`, { mode: 0o755 })
  mkdirSync(dir, { recursive: true })
  const tarball = join(dir, 'ravu-linux-x64.tar.gz')
  const tar = Bun.spawnSync(
    [
      'tar',
      '-czf',
      tarball,
      '-C',
      stage,
      'ravu',
    ],
  )
  if (tar.exitCode !== 0)
    throw new Error(tar.stderr.toString())
  const digest = createHash('sha256').update(readFileSync(tarball)).digest('hex')
  writeFileSync(join(dir, 'SHA256SUMS'), `${digest}  ravu-linux-x64.tar.gz\n`)
  rmSync(stage, { force: true, recursive: true })
}

it('installs the latest release into ~/.local/bin and prints the PATH line', () => {
  const testCase = makeCase()
  writeRelease(join(testCase.releases, 'latest', 'download'), '0.1.0')

  const result = runInstall(testCase)

  expect(result.stderr).toBe('')
  expect(result.code).toBe(0)
  expect(existsSync(join(testCase.installDir, 'ravu'))).toBe(true)
  expect(result.stdout).toContain('ravu/0.1.0')
  expect(result.stdout).toContain(`export PATH="${testCase.installDir}:$PATH"`)
  expect(result.stdout).toContain(`next: export PATH="${testCase.installDir}:$PATH" && ravu setup`)
})

it('skips the setup prompt when ravu is already configured', () => {
  const testCase = makeCase()
  writeRelease(join(testCase.releases, 'latest', 'download'), '0.1.0')
  mkdirSync(join(testCase.home, '.config', 'ravu'), { recursive: true })
  writeFileSync(join(testCase.home, '.config', 'ravu', 'config.toml'), 'character = "koi"\n')

  const result = runInstall(testCase)

  expect(result.code).toBe(0)
  expect(result.stdout).toContain('ravu/0.1.0')
  expect(result.stdout).not.toContain('ravu setup')
})

it('replaces the installed binary when it runs again', () => {
  const testCase = makeCase()
  writeRelease(join(testCase.releases, 'latest', 'download'), '0.1.0')
  expect(runInstall(testCase).code).toBe(0)

  writeRelease(join(testCase.releases, 'latest', 'download'), '0.2.0')
  const result = runInstall(testCase)

  expect(result.code).toBe(0)
  expect(readFileSync(join(testCase.installDir, 'ravu'), 'utf8')).toContain('ravu/0.2.0')
  expect(result.stdout).toContain('ravu/0.2.0')
})

it('does not print the PATH line when the install directory is on PATH', () => {
  const testCase = makeCase()
  writeRelease(join(testCase.releases, 'latest', 'download'), '0.1.0')

  const result = runInstall(testCase, {
    installDir: join(testCase.bin),
    path: `${testCase.bin}:${process.env.PATH}`,
  })

  expect(result.code).toBe(0)
  expect(result.stdout).not.toContain('export PATH=')
})

it('downloads the version named in RAVU_VERSION', () => {
  const testCase = makeCase()
  writeRelease(join(testCase.releases, 'download', 'v0.2.0'), '0.2.0')

  const result = runInstall(testCase, { version: 'v0.2.0' })

  expect(result.code).toBe(0)
  expect(result.stdout).toContain('ravu/0.2.0')
  expect(readFileSync(join(testCase.installDir, 'ravu'), 'utf8')).toContain('ravu/0.2.0')
})

it('refuses a checksum mismatch and keeps the installed binary', () => {
  const testCase = makeCase()
  const release = join(testCase.releases, 'latest', 'download')
  writeRelease(release, '0.1.0')
  writeFileSync(join(release, 'SHA256SUMS'), `${'0'.repeat(64)}  ravu-linux-x64.tar.gz\n`)
  mkdirSync(testCase.installDir, { recursive: true })
  writeFileSync(join(testCase.installDir, 'ravu'), 'old binary')

  const result = runInstall(testCase)

  expect(result.code).not.toBe(0)
  expect(result.stderr).toContain('mismatch')
  expect(result.stdout).not.toContain('ravu setup')
  expect(readFileSync(join(testCase.installDir, 'ravu'), 'utf8')).toBe('old binary')
})

it('refuses a platform that is not Linux', () => {
  const testCase = makeCase('Darwin', 'arm64')
  writeRelease(join(testCase.releases, 'latest', 'download'), '0.1.0')

  const result = runInstall(testCase)

  expect(result.code).not.toBe(0)
  expect(result.stderr).toContain('Darwin')
  expect(existsSync(join(testCase.installDir, 'ravu'))).toBe(false)
})

it('refuses an architecture that is not x64 or arm64', () => {
  const testCase = makeCase('Linux', 'i686')
  writeRelease(join(testCase.releases, 'latest', 'download'), '0.1.0')

  const result = runInstall(testCase)

  expect(result.code).not.toBe(0)
  expect(result.stderr).toContain('i686')
  expect(existsSync(join(testCase.installDir, 'ravu'))).toBe(false)
})
