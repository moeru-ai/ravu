import type { TestProject } from 'vitest/node'

import process from 'node:process'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { cliEntry } from './helpers'

declare module 'vitest' {
  export interface ProvidedContext {
    ravuBinary: string
  }
}

export default async (project: TestProject): Promise<() => void> => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-binary-'))
  const binary = join(directory, 'ravu')
  const build = Bun.spawn([
    'bun',
    'build',
    '--compile',
    cliEntry,
    '--outfile',
    binary,
    '--no-compile-autoload-dotenv',
    '--no-compile-autoload-bunfig',
  ], {
    env: { ...process.env, TMPDIR: directory },
    stderr: 'inherit',
    stdout: 'inherit',
  })
  if (await build.exited !== 0)
    throw new Error('bun build --compile failed')
  project.provide('ravuBinary', binary)
  return () => rmSync(directory, { force: true, recursive: true })
}
