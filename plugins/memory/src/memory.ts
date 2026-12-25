import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'

export const MEMORY_LIMIT = 4_000

export const readMemory = async (workspace: string | undefined): Promise<string | undefined> => {
  if (workspace === undefined)
    return undefined
  try {
    await using file = await open(join(workspace, 'MEMORY.md'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    return (await file.stat()).isFile()
      ? await file.readFile('utf8')
      : undefined
  }
  catch {
    return undefined
  }
}
