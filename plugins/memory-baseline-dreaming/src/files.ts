import type { JSONSchema7, Tool } from '@xsai/text'

import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'

import { tool } from '@xsai/text'

export interface DreamFiles {
  changed: () => string[]
  refused: () => boolean
  tools: Tool[]
}

export interface FileScope {
  knownSeqs?: Iterable<number>
  verifySeq?: (seq: number) => Promise<boolean>
  wiki?: string
  workspace: string
}

const CITATION = /(?:^|[^\w&])#([1-9]\d*)\b/g

const extractSeqs = (text: string): number[] => {
  const seqs: number[] = []
  for (const match of text.matchAll(CITATION))
    seqs.push(Number.parseInt(match[1], 10))
  return seqs
}

const PATH_SCHEMA: JSONSchema7 = {
  additionalProperties: false,
  properties: {
    path: {
      description: 'MEMORY.md, or a file under wiki/.',
      type: 'string',
    },
  },
  required: ['path'],
  type: 'object',
}

export const createFiles = async ({ knownSeqs = [], verifySeq, wiki, workspace }: FileScope): Promise<DreamFiles> => {
  const snapshot = new Map<string, string>()
  const changed = new Set<string>()
  const validSeqs = new Set<number>(knownSeqs)
  let refused = false

  const within = (path: string): string => {
    const full = resolve(workspace, path)
    const rel = relative(workspace, full).split(sep).join('/')
    if (rel === 'MEMORY.md')
      return rel
    if (wiki !== undefined && rel.startsWith('wiki/') && rel !== 'wiki/')
      return rel
    throw new Error(`Refused: ${path} is outside this dream's scope.`)
  }

  const existing = async (): Promise<string[]> => {
    const names: string[] = []
    const memory = await stat(join(workspace, 'MEMORY.md')).catch(() => undefined)
    if (memory?.isFile() === true)
      names.push('MEMORY.md')
    if (wiki === undefined)
      return names
    for (const entry of await readdir(wiki, { withFileTypes: true }).catch(() => [])) {
      if (entry.isFile())
        names.push(`wiki/${entry.name}`)
    }
    return names.sort((left, right) => left.localeCompare(right))
  }

  const current = async (rel: string): Promise<string> => readFile(join(workspace, rel), 'utf8').catch(() => '')

  const read = async (rel: string): Promise<string> => {
    const text = await current(rel)
    if (!snapshot.has(rel))
      snapshot.set(rel, text)
    return text
  }

  for (const rel of await existing()) {
    const text = await read(rel)
    for (const seq of extractSeqs(text))
      validSeqs.add(seq)
  }

  const verifyCitations = async (content: string): Promise<void> => {
    if (verifySeq === undefined)
      return
    const unknown: number[] = []
    for (const seq of new Set(extractSeqs(content))) {
      if (validSeqs.has(seq))
        continue
      if (await verifySeq(seq))
        validSeqs.add(seq)
      else
        unknown.push(seq)
    }
    if (unknown.length > 0) {
      const list = unknown.map(seq => `#${seq}`).join(', ')
      throw new Error(`Refused: unknown Journal citation ${list}. Cite only real #<seq> entries.`)
    }
  }

  const guard = async (rel: string): Promise<string> => {
    const text = await current(rel)
    if (text !== (snapshot.get(rel) ?? '')) {
      refused = true
      throw new Error(`Refused: ${rel} changed since the dream read it.`)
    }
    return text
  }

  return {
    changed: () => [
      ...changed,
    ].sort((left, right) => left.localeCompare(right)),
    refused: () => refused,
    tools: [
      tool({
        description: 'List the files this dream may change.',
        execute: async () => {
          const names = await existing()
          return names.length === 0
            ? 'No files.'
            : names.join('\n')
        },
        inputSchema: {
          additionalProperties: false,
          properties: {},
          type: 'object',
        },
        name: 'list_files',
      }),
      tool({
        description: 'Read MEMORY.md or a wiki page.',
        execute: async (input) => {
          const { path } = input as { path: string }
          return read(within(path))
        },
        inputSchema: PATH_SCHEMA,
        name: 'read_file',
      }),
      tool({
        description: 'Search the text of every file in scope.',
        execute: async (input) => {
          const { query } = input as { query: string }
          const found: string[] = []
          for (const rel of await existing()) {
            const text = await read(rel)
            for (const textLine of text.split('\n')) {
              if (textLine.includes(query))
                found.push(`${rel}: ${textLine}`)
            }
          }
          return found.length === 0
            ? 'No matches.'
            : found.join('\n')
        },
        inputSchema: {
          additionalProperties: false,
          properties: {
            query: { type: 'string' },
          },
          required: ['query'],
          type: 'object',
        },
        name: 'search_files',
      }),
      tool({
        description: 'Write a whole file in scope. Refused when the file changed since the dream read it.',
        execute: async (input) => {
          const { content, path } = input as { content: string, path: string }
          const rel = within(path)
          const text = await guard(rel)
          await verifyCitations(content)
          await mkdir(dirname(join(workspace, rel)), { recursive: true })
          await writeFile(join(workspace, rel), content)
          snapshot.set(rel, content)
          if (content !== text)
            changed.add(rel)
          return `Wrote ${rel}.`
        },
        inputSchema: {
          additionalProperties: false,
          properties: {
            content: { type: 'string' },
            path: { type: 'string' },
          },
          required: ['path', 'content'],
          type: 'object',
        },
        name: 'write_file',
      }),
      tool({
        description: 'Replace the first occurrence of text in a file in scope. Refused when the file changed since the dream read it.',
        execute: async (input) => {
          const { new: replacement, old, path } = input as { new: string, old: string, path: string }
          const rel = within(path)
          const text = await guard(rel)
          if (!text.includes(old))
            throw new Error(`${rel} does not contain that text.`)
          const next = text.replace(old, replacement)
          await verifyCitations(next)
          await writeFile(join(workspace, rel), next)
          snapshot.set(rel, next)
          if (next !== text)
            changed.add(rel)
          return `Edited ${rel}.`
        },
        inputSchema: {
          additionalProperties: false,
          properties: {
            new: { type: 'string' },
            old: { type: 'string' },
            path: { type: 'string' },
          },
          required: ['path', 'old', 'new'],
          type: 'object',
        },
        name: 'edit_file',
      }),
    ],
  }
}
