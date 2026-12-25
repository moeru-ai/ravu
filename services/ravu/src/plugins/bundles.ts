import process from 'node:process'

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { z } from 'zod'

import { writeFileAtomic } from '../atomic'

export interface BundleFiles {
  plugin?: string
}

const bundleEntrySchema = z.strictObject({
  plugin: z.string().optional(),
  version: z.string(),
})

const bundleIndexSchema = z.record(z.string(), bundleEntrySchema)

export type BundleEntry = z.infer<typeof bundleEntrySchema>
type BundleIndex = z.infer<typeof bundleIndexSchema>

const pluginsDirectory = (home: string): string => join(home, 'plugins')

const ensurePluginsDirectory = (home: string): string => {
  const directory = pluginsDirectory(home)
  mkdirSync(directory, { recursive: true })
  const packageJson = join(directory, 'package.json')
  if (!existsSync(packageJson))
    writeFileSync(packageJson, '{\n  "private": true\n}\n')
  return directory
}

export const runBun = async (home: string, args: string[]): Promise<void> => {
  const child = Bun.spawn([process.execPath, ...args], {
    cwd: ensurePluginsDirectory(home),
    env: {
      ...process.env,
      BUN_BE_BUN: '1',
    },
    stderr: 'inherit',
    stdout: 'inherit',
  })
  const code = await child.exited
  if (code !== 0)
    throw new Error(`ravu ${args.join(' ')} exited with ${code}`)
}

export const bundlesDirectory = (home: string): string => join(pluginsDirectory(home), 'dist')

export const readBundleIndex = (home: string): BundleIndex => {
  const path = join(bundlesDirectory(home), 'index.json')
  if (!existsSync(path))
    return {}
  const parsed = bundleIndexSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')))
  if (!parsed.success)
    throw new Error(`Invalid plugin bundle index at ${path}:\n${z.prettifyError(parsed.error)}`)
  return parsed.data
}

const writeBundleIndex = (home: string, index: BundleIndex): void => {
  const directory = bundlesDirectory(home)
  mkdirSync(directory, { recursive: true })
  writeFileAtomic(join(directory, 'index.json'), `${JSON.stringify(index, null, 2)}\n`)
}

const bundleFiles = (home: string, files: BundleFiles | undefined): string[] => [
  ...(files?.plugin === undefined
    ? []
    : [
        join(bundlesDirectory(home), files.plugin),
      ]),
]

const safeBundleName = (name: string): string => name.replace(/^@/, '').replace(/[^\w.-]+/g, '-')

export const buildBundle = async (home: string, packageDirectory: string, entry: string, name: string): Promise<string> => {
  const directory = bundlesDirectory(home)
  mkdirSync(directory, { recursive: true })
  const temporary = join(directory, `.bundle-${process.pid}-${Date.now()}.js`)
  try {
    await runBun(home, [
      'build',
      resolve(packageDirectory, entry),
      '--target=bun',
      '--outfile',
      temporary,
    ])
    const digest = createHash('sha256').update(readFileSync(temporary)).digest('hex').slice(0, 10)
    const file = `${safeBundleName(name)}-${digest}.js`
    renameSync(temporary, join(directory, file))
    return file
  }
  finally {
    rmSync(temporary, { force: true })
  }
}

const removeBundleFiles = (home: string, files: BundleFiles | undefined, index: BundleIndex): void => {
  const kept = new Set(Object.values(index).flatMap(entry => bundleFiles(home, entry)))
  for (const file of bundleFiles(home, files)) {
    if (!kept.has(file))
      rmSync(file, { force: true })
  }
}

export const setBundleIndexEntry = (home: string, name: string, entry: BundleEntry | undefined): void => {
  const index = readBundleIndex(home)
  const previous = index[name]
  if (entry === undefined)
    delete index[name]
  else
    index[name] = entry
  writeBundleIndex(home, index)
  removeBundleFiles(home, previous, index)
}
