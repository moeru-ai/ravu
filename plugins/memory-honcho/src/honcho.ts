import type { Peer } from '@honcho-ai/sdk'
import type { Entry, Journal } from '@ravu/journal'
import type { Hit, MemoryProvider, SearchRequest } from '@ravu/plugin-memory'

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { Honcho } from '@honcho-ai/sdk'
import { formatMoment } from '@ravu/core'
import { interleaveHits, spokenText } from '@ravu/plugin-memory'
import { z } from 'zod'

export interface HonchoMemoryOptions {
  apiKey?: string
  baseUrl: string
  journal: Pick<Journal, 'query'>
  path: string
  timeZone: string
  workspace: string
}

interface State {
  ingestedThrough: number
  messages: Record<string, string>
  people: string[]
  scene: string
}

const HER = 'ravu'
const MAIN_SESSION = 'main'
const MESSAGE_LIMIT = 25_000
const namePattern = /[^\w-]/g

const stateSchema = z.object({
  ingestedThrough: z.number().int().nonnegative().default(0),
  messages: z.record(z.string(), z.string()).default({}),
  people: z.array(z.string()).default([]),
  scene: z.string().default(MAIN_SESSION),
})

const safeName = (name: string): string => name.replace(namePattern, '-')

const readState = (path: string): State => {
  if (!existsSync(path))
    return stateSchema.parse({})
  try {
    return stateSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
  }
  catch (error) {
    throw new Error(`the Honcho memory state at ${path} could not be read: ${String(error)}`)
  }
}

export const createHonchoMemory = ({ apiKey, baseUrl, journal, path, timeZone, workspace }: HonchoMemoryOptions): MemoryProvider => {
  const honcho = new Honcho({
    ...(apiKey !== undefined && { apiKey }),
    baseURL: baseUrl,
    workspaceId: workspace,
  })
  const formatTime = formatMoment(timeZone)
  const state = readState(path)
  const peers = new Map<string, Promise<Peer>>()

  const peerOf = async (id: string): Promise<Peer> => {
    let peer = peers.get(id)
    if (peer === undefined) {
      peer = honcho.peer(id)
      peers.set(id, peer)
    }
    return peer
  }

  const save = (): void => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(state))
  }

  const ingest = async (entries: Entry[]): Promise<void> => {
    const incoming = entries.filter((entry): entry is Entry<'message'> => entry.kind === 'message' && entry.seq > state.ingestedThrough)
    if (incoming.length === 0)
      return
    const causes = [
      ...new Set(incoming.flatMap(entry => entry.causedBy ?? [])),
    ]
    const events = new Map((causes.length === 0
      ? []
      : await journal.query({ ids: causes })).map(entry => [entry.id, entry]))
    const sessions = new Map<string, { messages: { entry: Entry<'message'>, peer: string, text: string }[], peers: Set<string> }>()
    const people = new Set(state.people)
    const messages = new Map(Object.entries(state.messages))
    let scene = state.scene
    for (const entry of incoming) {
      const text = spokenText(entry, formatTime)
      if (text === '')
        continue
      const causing = (entry.causedBy ?? []).flatMap((id) => {
        const caused = events.get(id)
        return caused === undefined
          ? []
          : [caused]
      })
      const named = causing.flatMap(caused => caused.kind === 'event'
        ? (caused.data.people ?? []).map(safeName)
        : [])
      const causedScene = causing.flatMap(caused => caused.kind === 'event' && caused.data.scene !== undefined
        ? [
            safeName(caused.data.scene),
          ]
        : []).at(0)
      for (const person of named)
        people.add(person)
      scene = causedScene ?? scene
      const peer = entry.data.role === 'user'
        ? named[0] ?? HER
        : HER
      const group = sessions.get(scene) ?? {
        messages: [],
        peers: new Set<string>([HER]),
      }
      sessions.set(scene, group)
      group.peers.add(peer)
      group.messages.push({ entry, peer, text })
    }
    for (const [name, group] of sessions) {
      const session = await honcho.session(name, {
        peers: [...group.peers].map(peer => [
          peer,
          { observeMe: true, observeOthers: peer === HER },
        ] as [string, { observeMe: boolean, observeOthers: boolean }]),
      })
      const posted = await session.addMessages(await Promise.all(group.messages.map(async ({ entry, peer, text }) =>
        (await peerOf(peer)).message(text.slice(0, MESSAGE_LIMIT), {
          createdAt: new Date(entry.at).toISOString(),
          metadata: { ravu_id: entry.id },
        }))))
      for (const message of posted) {
        if (typeof message.metadata.ravu_id === 'string')
          messages.set(message.id, message.metadata.ravu_id)
      }
    }
    state.ingestedThrough = Math.max(state.ingestedThrough, ...incoming.map(entry => entry.seq))
    state.messages = Object.fromEntries(messages)
    state.people = [...people]
    state.scene = scene
    save()
  }

  const ingestedThrough = async (): Promise<number> => state.ingestedThrough

  const search = async ({ limit, query }: SearchRequest): Promise<Hit[]> => {
    const [messages, conclusions] = await Promise.all([
      honcho.search(query, { limit }),
      Promise.all(state.people.map(async person => (await peerOf(HER)).conclusionsOf(person).query(query, limit))),
    ])
    const derived = conclusions.flat().flatMap((conclusion): Hit[] => {
      const sourceIds = [
        ...new Set((conclusion.sourceMessageIds ?? []).flatMap(id => state.messages[id] === undefined
          ? []
          : [state.messages[id]])),
      ]
      return sourceIds.length === 0
        ? []
        : [
            { sourceIds, text: conclusion.content, type: 'derived' },
          ]
    })
    const raw = messages.flatMap((message): Hit[] => typeof message.metadata.ravu_id === 'string'
      ? [
          {
            sourceIds: [message.metadata.ravu_id],
            text: message.content,
            type: 'raw',
          },
        ]
      : [])
    return interleaveHits(derived, raw, limit)
  }

  return {
    ingest,
    ingestedThrough,
    search,
  }
}
