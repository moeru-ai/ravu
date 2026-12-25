import process from 'node:process'

import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const GIT_AUTHOR = {
  GIT_AUTHOR_EMAIL: 'ravu@localhost',
  GIT_AUTHOR_NAME: 'RAVU',
  GIT_COMMITTER_EMAIL: 'ravu@localhost',
  GIT_COMMITTER_NAME: 'RAVU',
}

const git = (workspace: string, args: string[]): string => {
  const result = Bun.spawnSync([
    'git',
    ...args,
  ], {
    cwd: workspace,
    env: {
      ...process.env,
      ...GIT_AUTHOR,
    },
    stderr: 'pipe',
    stdout: 'pipe',
  })
  if (result.exitCode !== 0)
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.toString().trim()}`)
  return result.stdout.toString()
}

export const ensureWorkspace = (workspace: string): void => {
  mkdirSync(join(workspace, 'skills'), { recursive: true })
  if (!existsSync(join(workspace, '.git')))
    git(workspace, ['init'])
}

export const commitPaths = (workspace: string, paths: readonly string[], message: string): void => {
  if (paths.length === 0 || git(workspace, [
    'status',
    '--porcelain',
    '--',
    ...paths,
  ]).trim() === '') {
    return
  }
  git(workspace, ['add', '-A', '--', ...paths])
  git(workspace, [
    'commit',
    '--no-gpg-sign',
    '-m',
    message,
    '--',
    ...paths,
  ])
}
