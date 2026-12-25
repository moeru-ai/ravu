import type { Clock } from '../host/clock'
import type { McpSkill } from '../mcp/types'

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { errorMessageFrom } from '@moeru/std/error'
import { z } from 'zod'

import { curate, staleLine } from './curation'

const INTRO = 'A skill is a set of instructions in a `SKILL.md` file. Read the whole file before you act when a task matches a skill\'s description. Each line below names a skill, what it does, and the path of its `SKILL.md` file (or `(mcp: <server> <uri>)` for an MCP skill to read with `read_mcp_resource`).'

export interface Skill {
  description?: string
  folder: string
  name: string
  plugins: Record<string, Record<string, unknown>>
}

const skillFrontmatterSchema = z.looseObject({
  description: z.string().optional(),
  name: z.string().min(1).refine(name => name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\'), {
    message: 'must be a single path segment',
  }),
})

export const parseSkill = (document: string, where: string): { body: string, description?: string, name: string } => {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(document)
  if (frontmatter === null)
    throw new Error(`Skill at ${where} has no frontmatter in SKILL.md`)
  const parsed = skillFrontmatterSchema.safeParse(Bun.YAML.parse(frontmatter[1] ?? ''))
  if (!parsed.success)
    throw new Error(`Skill at ${where} has invalid frontmatter:\n${z.prettifyError(parsed.error)}`)
  return {
    ...(parsed.data.description !== undefined && { description: parsed.data.description }),
    body: document.slice(frontmatter[0].length).replace(/^(?:\r?\n)+/, ''),
    name: parsed.data.name,
  }
}

const isMapping = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const readRavuYaml = (path: string): Record<string, Record<string, unknown>> => {
  if (!existsSync(path))
    return {}
  let parsed: unknown
  try {
    parsed = Bun.YAML.parse(readFileSync(path, 'utf8'))
  }
  catch (error) {
    throw new Error(`Invalid ${path}: ${errorMessageFrom(error) ?? String(error)}`)
  }
  if (parsed === null)
    return {}
  if (!isMapping(parsed))
    throw new Error(`Invalid ${path}: it is not a mapping of plugin sections.`)
  const plugins: Record<string, Record<string, unknown>> = {}
  for (const [name, section] of Object.entries(parsed)) {
    if (section === null) {
      plugins[name] = {}
      continue
    }
    if (!isMapping(section))
      throw new Error(`Invalid ${path}: the section '${name}' is not a mapping of plugin options.`)
    plugins[name] = section
  }
  return plugins
}

const foldersIn = (directory: string): string[] => existsSync(directory)
  ? readdirSync(directory, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => join(directory, entry.name))
  : []

export const readSkills = (directory: string): Skill[] => foldersIn(directory).flatMap((folder) => {
  try {
    const { description, name } = parseSkill(readFileSync(join(folder, 'SKILL.md'), 'utf8'), folder)
    return [
      {
        ...(description !== undefined && { description }),
        folder,
        name,
        plugins: readRavuYaml(join(folder, 'agents', 'ravu.yaml')),
      },
    ]
  }
  catch (error) {
    console.warn(`[ravu/skills] skipped ${folder}:`, error)
    return []
  }
})

const line = (skill: Skill, path: string): string => `- ${skill.name}: ${skill.description ?? ''} (${path})`

const byName = (left: Skill, right: Skill): number => left.name.localeCompare(right.name)

export interface CatalogOptions {
  clock: Clock
  disabledSkills: readonly string[]
  mcpSkills?: readonly McpSkill[]
  reads: Map<string, number>
  workspace: string | undefined
}

export const catalog = ({ clock, disabledSkills, mcpSkills = [], reads, workspace }: CatalogOptions): string | undefined => {
  const all: string[] = []
  let stale: string[] = []
  if (workspace !== undefined) {
    const own = curate(readSkills(join(workspace, 'skills')).toSorted(byName), reads, clock.now())
    stale = own.stale.filter(name => !disabledSkills.includes(name))
    const listed = new Set(own.names)
    all.push(
      ...own.active
        .filter(skill => !disabledSkills.includes(skill.name))
        .map(skill => line(skill, `skills/${skill.name}/SKILL.md`)),
    )
    const add = (directory: string, pathOf: (skill: Skill) => string): void => {
      for (const skill of readSkills(directory).toSorted(byName)) {
        if (disabledSkills.includes(skill.name) || listed.has(skill.name))
          continue
        listed.add(skill.name)
        all.push(line(skill, pathOf(skill)))
      }
    }
    add(join(workspace, '.agents', 'skills'), skill => `.agents/skills/${skill.name}/SKILL.md`)
    add(join(workspace, '.ravu', 'skills'), skill => `.ravu/skills/${skill.name}/SKILL.md`)
  }
  const sortedMcp = mcpSkills
    .filter(skill => !disabledSkills.includes(skill.name) && !disabledSkills.includes(`${skill.capability}/${skill.name}`))
    .toSorted((left, right) => `${left.capability}/${left.name}`.localeCompare(`${right.capability}/${right.name}`) || left.uri.localeCompare(right.uri))
  for (const skill of sortedMcp)
    all.push(`- ${skill.capability}/${skill.name}: ${skill.description} (mcp: ${skill.capability} ${skill.uri})`)
  if (stale.length > 0)
    all.push(staleLine(stale))
  return all.length === 0
    ? undefined
    : `${INTRO}\n${all.join('\n')}`
}
