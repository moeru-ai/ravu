import process from 'node:process'

import { renameSync, writeFileSync } from 'node:fs'

export const writeFileAtomic = (path: string, contents: string, mode?: number): void => {
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temporary, contents, mode === undefined
    ? undefined
    : { mode })
  renameSync(temporary, path)
}
