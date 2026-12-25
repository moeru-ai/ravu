import type { Entry } from '@ravu/journal'

import type { Skill } from './catalog'

import { statSync } from 'node:fs'
import { join } from 'node:path'

const DAY = 86_400_000
const ACTIVE_MS = 30 * DAY
const STALE_MS = 120 * DAY
const STALE_LEAD = 'Stale skills (read one\'s `SKILL.md` to bring it back):'

export const staleLine = (stale: readonly string[]): string => `${STALE_LEAD} ${stale.join(', ')}.`

export const readNames = (argumentsText: string): string[] => [
  ...argumentsText.matchAll(/(?<!\.ravu\/)skills\/([^/\s"'\\]+)\/SKILL\.md/g),
].flatMap(match => match[1] === undefined
  ? []
  : [match[1]])

export const foldReads = (reads: Map<string, number>, entry: Entry<'message'>): void => {
  const message = entry.data
  if (message.role !== 'assistant' || typeof message.content === 'string')
    return
  for (const part of message.content) {
    if (part.type !== 'tool-call')
      continue
    for (const name of readNames(part.arguments))
      reads.set(name, Math.max(reads.get(name) ?? 0, entry.at))
  }
}

export const curate = (skills: readonly Skill[], reads: Map<string, number>, now: number): { active: Skill[], names: Set<string>, stale: string[] } => {
  const active: Skill[] = []
  const names = new Set<string>()
  const stale: string[] = []
  for (const skill of skills) {
    names.add(skill.name)
    const last = reads.get(skill.name) ?? statSync(join(skill.folder, 'SKILL.md')).mtimeMs
    if (now - last < ACTIVE_MS)
      active.push(skill)
    else if (now - last <= STALE_MS)
      stale.push(skill.name)
  }
  return {
    active,
    names,
    stale,
  }
}
