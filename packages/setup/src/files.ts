import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { pid } from 'node:process'

export const readSecretsFile = (path: string): Record<string, string> => {
  if (!existsSync(path))
    return {}
  const mode = statSync(path).mode & 0o777
  if (mode !== 0o600)
    throw new Error(`The secrets file ${path} has mode ${mode.toString(8)}, but it must be 600. Run "chmod 600 ${path}".`)
  const secrets: Record<string, string> = {}
  for (const [index, line] of readFileSync(path, 'utf8').split(/\r?\n/).entries()) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#'))
      continue
    const match = /^([A-Z_]\w*)=(.*)$/i.exec(trimmed)
    if (match === null)
      throw new Error(`Invalid line ${index + 1} in ${path}: expected NAME=value.`)
    const value = match[2].trim()
    secrets[match[1]] = /^(['"]).*\1$/.test(value)
      ? value.slice(1, -1)
      : value
  }
  return secrets
}

/** Replaces each `${NAME}` in a value with what `variable` answers for `NAME`. */
export const expandVariables = (value: unknown, variable: (name: string) => string): unknown => {
  if (typeof value === 'string')
    return value.replace(/\$\{([^}]+)\}/g, (_, name: string) => variable(name))
  if (Array.isArray(value))
    return value.map(item => expandVariables(item, variable))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      expandVariables(item, variable),
    ]))
  }
  return value
}

export const writeSecret = (path: string, name: string, value: string): void => {
  const kept = existsSync(path)
    ? readFileSync(path, 'utf8').split(/\r?\n/).filter((line) => {
        const separator = line.indexOf('=')
        return line.trim() !== '' && (separator === -1 || line.slice(0, separator) !== name)
      })
    : []
  const temporary = `${path}.${pid}.${Date.now()}.tmp`
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(temporary, `${[...kept, `${name}=${value}`].join('\n')}\n`, { mode: 0o600 })
  renameSync(temporary, path)
}
