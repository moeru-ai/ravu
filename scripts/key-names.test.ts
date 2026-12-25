import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect, it } from 'bun:test'

const root = join(import.meta.dir, '..')
const keyPattern = /(?:defineKey<.*?>|provide)\((['`])(.+?)\1/g

const sourcesOf = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory())
      return sourcesOf(path)
    return entry.name.endsWith('.ts')
      ? [path]
      : []
  })

const packagesIn = (group: string): { directory: string, name: string }[] =>
  readdirSync(join(root, group), { withFileTypes: true })
    .map(entry => join(root, group, entry.name))
    .filter(directory => existsSync(join(directory, 'package.json')))
    .map((directory) => {
      const { name } = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { name: string }
      return { directory, name }
    })

const keysIn = (file: string): string[] =>
  [
    ...readFileSync(file, 'utf8').matchAll(keyPattern),
  ].map(match => match[2])

it('names every key after the package that declares it', () => {
  const misnamed = ['packages', 'plugins']
    .flatMap(packagesIn)
    .filter(({ directory }) => existsSync(join(directory, 'src')))
    .flatMap(({ directory, name }) => sourcesOf(join(directory, 'src'))
      .flatMap(file => keysIn(file)
        .filter(key => key !== name && !key.startsWith(`${name}/`))
        .map(key => `${file.slice(root.length + 1)}: ${key}`)))
  expect(misnamed).toEqual([])
})
