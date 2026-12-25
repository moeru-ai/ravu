import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'

import { expect, it } from 'vitest'

import { executeRavu, makeHome, removeHome } from './helpers'

const writeSource = (directory: string, name: string): void => {
  mkdirSync(join(directory, name), { recursive: true })
  writeFileSync(join(directory, name, 'SKILL.md'), `---\nname: ${name}\ndescription: A ${name} skill.\n---\n\nFollow these steps.\n`)
}

it('installs, lists and removes a skill from a local source', async () => {
  const home = makeHome()
  const source = mkdtempSync(join(tmpdir(), 'ravu-skills-source-'))
  try {
    writeSource(source, 'demo')

    const added = await executeRavu(home, ['skills', 'add', source])
    expect(added.code, added.stderr).toBe(0)
    expect(added.stdout).toContain('demo')
    expect(existsSync(join(home, '.agents', 'skills', 'demo', 'SKILL.md'))).toBe(true)

    const listed = await executeRavu(home, ['skills', 'list'])
    expect(listed.code, listed.stderr).toBe(0)
    expect(listed.stdout.trim()).toBe('demo: A demo skill.')

    const removed = await executeRavu(home, ['skills', 'remove', 'demo'])
    expect(removed.code, removed.stderr).toBe(0)
    expect(existsSync(join(home, '.agents', 'skills', 'demo'))).toBe(false)

    const listedAgain = await executeRavu(home, ['skills', 'list'])
    expect(listedAgain.stdout).toBe('')
  }
  finally {
    rmSync(source, { force: true, recursive: true })
    removeHome(home)
  }
})

it('installs a skill from a path relative to the current directory', async () => {
  const home = makeHome()
  const source = mkdtempSync(join(process.cwd(), '.ravu-skills-source-'))
  try {
    writeSource(source, 'demo')

    const added = await executeRavu(home, ['skills', 'add', `./${relative(process.cwd(), source)}`])
    expect(added.code, added.stderr).toBe(0)
    expect(existsSync(join(home, '.agents', 'skills', 'demo', 'SKILL.md'))).toBe(true)
  }
  finally {
    rmSync(source, { force: true, recursive: true })
    removeHome(home)
  }
})

it('refuses to remove a skill that is not installed', async () => {
  const home = makeHome()
  try {
    const removed = await executeRavu(home, ['skills', 'remove', 'missing'])
    expect(removed.code).toBe(1)
    expect(removed.stderr).toContain('No skill named \'missing\' is installed.')
  }
  finally {
    removeHome(home)
  }
})
