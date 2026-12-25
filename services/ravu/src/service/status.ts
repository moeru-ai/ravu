import type { Entry } from '@ravu/journal'
import type { Message } from '@xsai/text'

import type { RavuHome } from '../config'
import type { OwnerOptions } from '../setup'

import process from 'node:process'

import { join } from 'node:path'

import { errorMessageFrom } from '@moeru/std/error'
import { SKIP_MS } from '@ravu/providers'

import { readConfigFileIfValid } from '../config'
import { openJournal } from '../journal'
import { allPlugins, isEnabled } from '../plugins'
import { writeError, writeLine } from '../setup'
import { runningPid } from './pid'

const duration = (milliseconds: number): string => {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  if (seconds < 60)
    return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60)
    return `${minutes}m ${seconds % 60}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m`
}

const cut = (line: string, width: number): string => line.length <= width
  ? line
  : `${line.slice(0, Math.max(0, width - 1))}…`

const short = (value: string, width = 40): string => {
  const plain = value.replace(/\s+/g, ' ').trim()
  return plain.length <= width
    ? plain
    : `${plain.slice(0, width - 1)}…`
}

type Part = Exclude<Message['content'], string>[number]

const partsOf = (entry: Entry<'message'>): readonly Part[] => typeof entry.data.content === 'string'
  ? []
  : entry.data.content

interface ToolCall {
  arguments: string
  at: number
  name: string
}

const callsOf = (entry: Entry<'message'>): ToolCall[] => entry.data.role === 'assistant'
  ? partsOf(entry).flatMap(part => part.type === 'tool-call'
      ? [
          { arguments: part.arguments, at: entry.at, name: part.name },
        ]
      : [])
  : []

const runningLine = (call: ToolCall, now: number): string => {
  const argumentsText = short(call.arguments)
  return `running ${call.name}(${argumentsText}) for ${duration(now - call.at)}`
}

const thinkingLine = (at: number, now: number): string => `thinking for ${duration(now - at)}`

const activityOf = (entry: Entry, calls: readonly ToolCall[], now: number): string | undefined => {
  if (entry.kind === 'turn') {
    return entry.data.phase === 'start'
      ? thinkingLine(entry.at, now)
      : 'idle'
  }
  if (entry.kind === 'event')
    return thinkingLine(entry.at, now)
  if (entry.kind === 'message') {
    const here = callsOf(entry)
    if (here.length > 0)
      return `running ${here.map(call => `${call.name}(${short(call.arguments)})`).join(', ')} for ${duration(now - entry.at)}`
    return entry.data.role === 'assistant'
      ? 'idle'
      : thinkingLine(entry.at, now)
  }
  if (entry.kind === 'step' && entry.data.reason === 'tool-calls') {
    const call = calls.toSorted((left, right) => right.at - left.at).at(0)
    return call === undefined
      ? undefined
      : runningLine(call, now)
  }
  return undefined
}

const activity = (entries: readonly Entry[], now: number, running: boolean): string => {
  if (!running)
    return 'idle'
  const calls = entries.flatMap(entry => entry.kind === 'message'
    ? callsOf(entry)
    : [])
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const line = activityOf(entries[index], calls, now)
    if (line !== undefined)
      return line
  }
  return 'idle'
}

const capabilityOutages = (entries: readonly Entry[]): string[] => {
  const down = new Map<string, string>()
  for (const entry of entries) {
    if (entry.kind !== 'event' || entry.data.capability === undefined)
      continue
    const { capability, text } = entry.data
    if (text.includes('is available again'))
      down.delete(capability)
    else if (text.includes('is unavailable'))
      down.set(capability, text)
  }
  return [
    ...down.values(),
  ]
}

const failedTurn = (entries: readonly Entry[]): string | undefined => {
  const ends = entries.filter((entry): entry is Entry<'turn'> => entry.kind === 'turn' && entry.data.phase === 'end')
  const last = ends.at(-1)
  if (last === undefined || last.data.phase !== 'end' || last.data.status !== 'failed')
    return undefined
  const lastSuccess = ends.findLast(entry => entry.data.phase === 'end' && entry.data.status !== 'failed')
  const failed = ends.filter(entry => entry.data.phase === 'end' && entry.seq > (lastSuccess?.seq ?? 0) && entry.data.status === 'failed').length
  const turns = failed === 1
    ? 'turn'
    : 'turns'
  return `the last turn failed: ${last.data.error ?? 'no error recorded'}. ${failed} ${turns} failed since the last success.`
}

const fallbackLine = (entries: readonly Entry[], now: number): string | undefined => {
  const steps = entries.filter(entry => entry.kind === 'step')
  const lastStep = steps.at(-1)
  if (lastStep === undefined)
    return undefined
  const previousStep = steps.at(-2)?.seq ?? 0
  const switched = entries.filter((entry): entry is Entry<'event'> => entry.kind === 'event'
    && entry.data.capability === 'model'
    && entry.seq > previousStep
    && entry.seq < lastStep.seq).at(-1)
  if (switched === undefined)
    return undefined
  const left = switched.at + SKIP_MS - now
  return left > 0
    ? `${switched.data.text} (${Math.ceil(left / 1000)}s left)`
    : switched.data.text
}

const outages = (entries: readonly Entry[], now: number, running: boolean): string[] => {
  const failed = failedTurn(entries)
  const fallback = fallbackLine(entries, now)
  return [
    ...(!running
      ? ['she is not running.']
      : []),
    ...(failed === undefined
      ? []
      : [failed]),
    ...(fallback === undefined
      ? []
      : [`FALLBACK: ${fallback}`]),
    ...capabilityOutages(entries),
  ]
}

const pluginLines = async (home: RavuHome, entries: readonly Entry[]): Promise<{ failures: string[], lines: string[] }> => {
  const config = readConfigFileIfValid(join(home.config, 'config.toml'))
  const plugins = allPlugins(home).filter(plugin => isEnabled(plugin, config?.plugins ?? {}))
  const failures: string[] = []
  const lines: string[] = []
  for (const plugin of plugins) {
    if (plugin.status === undefined)
      continue
    try {
      const { status } = await plugin.status()
      const line = status(entries)
      if (line !== undefined)
        lines.push(line)
    }
    catch (error) {
      failures.push(`the plugin '${plugin.name}' failed to report its status: ${errorMessageFrom(error) ?? String(error)}`)
    }
  }
  return { failures, lines }
}

export const statusCommand = async (home: RavuHome, options: OwnerOptions = {}): Promise<void> => {
  const now = options.now?.() ?? Date.now()
  const running = runningPid(home.data)
  const journal = openJournal(home)
  let entries: Entry[] = []
  try {
    entries = journal === undefined
      ? []
      : await journal.query()
  }
  finally {
    await journal?.close()
  }
  const state = running === undefined
    ? 'not running'
    : 'running'
  writeLine(options, `${state} · ${activity(entries, now, running !== undefined)}`)
  for (const line of outages(entries, now, running !== undefined))
    writeLine(options, `OUTAGE: ${line} See journalctl --user -u ravu -e`)
  const out = options.stdout ?? process.stdout
  const width = options.columns ?? (out.isTTY === true
    ? out.columns ?? 120
    : 120)
  const { failures, lines } = await pluginLines(home, entries)
  for (const failure of failures)
    writeError(options, failure)
  for (const line of lines)
    writeLine(options, cut(line, width))
}
