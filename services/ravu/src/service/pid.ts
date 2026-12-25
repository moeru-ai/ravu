import process from 'node:process'

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  }
  catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export const pidFile = (data: string): string => join(data, 'runtime', 'ravu.pid')

export const writePid = (data: string): void => {
  mkdirSync(dirname(pidFile(data)), { recursive: true })
  writeFileSync(pidFile(data), `${process.pid}\n`)
}

export const removePid = (data: string): void => {
  rmSync(pidFile(data), { force: true })
}

export const runningPid = (data: string): number | undefined => {
  const path = pidFile(data)
  if (!existsSync(path))
    return undefined
  const pid = Number.parseInt(readFileSync(path, 'utf8').trim(), 10)
  return Number.isInteger(pid) && pid > 0 && alive(pid)
    ? pid
    : undefined
}
