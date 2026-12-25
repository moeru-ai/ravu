import process from 'node:process'

export interface OwnerOptions {
  columns?: number
  follow?: { pollMs?: number, signal?: AbortSignal }
  now?: () => number
  stderr?: { write: (text: string) => unknown }
  stdout?: { columns?: number, isTTY?: boolean, write: (text: string) => unknown }
  tty?: boolean
}

export const emit = (options: OwnerOptions, text: string): void => {
  (options.stdout ?? process.stdout).write(text)
}

export const writeLine = (options: OwnerOptions, line: string): void => emit(options, `${line}\n`)

export const writeError = (options: OwnerOptions, line: string): void => {
  (options.stderr ?? process.stderr).write(`${line}\n`)
}
