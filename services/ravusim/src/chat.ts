import type { Clock } from '@ravu/core'
import type { EventCheckArgs, EventOccurrence, PollResult } from '@ravu/mcp-events'
import type { LanguageModel } from '@xsai/text'

import type { ChatLine, GroupLine } from './owner'
import type { Interval, ScenarioGroup } from './scenario'

import { stderr } from 'node:process'

import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { errorMessageFrom } from '@moeru/std/error'
import { bubblesOf, bubbleText } from '@ravu/core/bubbles'
import { errorResult, registerEvents, textResult } from '@ravu/mcp-events'
import { z } from 'zod'

import { askGroupMembers, askOwner, askOwnerInGroup, HER_NAME } from './owner'
import { isAway } from './scenario'
import { momentFormat } from './time'

const MINUTE = 60_000
const REPLY_MIN_MS = MINUTE
const REPLY_MAX_MS = 5 * MINUTE
const POLL_MS = 20

const SCENE = 'simchat'
export const GROUP_SCENE = 'simchat:group'
const OWNER_ID = 1
const GROUP_CHAT_ID = -1

const SEND_DESCRIPTION = 'How you talk: send text to the open chat. It splits bubbles. Text is Markdown.'
const GROUP_SEND_DESCRIPTION = 'How you talk: send text to the owner chat, or to the group with chat "group". It splits bubbles. Text is Markdown.'

export interface SimChat {
  busy: () => boolean
  close: () => Promise<void>
  ownerCalls: () => number
  url: string
}

export interface SimChatGroup extends ScenarioGroup {
  model: LanguageModel
}

export interface SimChatOptions {
  away: readonly Interval[]
  clock: Clock
  group?: SimChatGroup
  messages: readonly { at: number, text: string }[]
  name: string
  /** Without it, the owner sends only the scripted messages and never answers her. */
  owner?: { model: LanguageModel, persona: string }
  timeZone: string
}

interface Boundary {
  at: number
  from: number
  opening: boolean
}

interface DirectHeldEvent {
  at: number
  chat: 'direct'
  seq: number
  text: string
}

interface GroupHeldEvent {
  at: number
  chat: 'group'
  groupTitle: string
  owner: boolean
  rawText: string
  rendered: string
  senderId: number
  senderName: string
  seq: number
}

interface GroupPerson {
  id: number
  name: string
  owner: boolean
}

type HeldEvent = DirectHeldEvent | GroupHeldEvent

export const startSimChat = ({ away, clock, group, messages, name, owner, timeZone }: SimChatOptions): SimChat => {
  const format = momentFormat(timeZone)
  const chat: ChatLine[] = []
  const groupChat: GroupLine[] = []
  const held: HeldEvent[] = []
  const boundaries = away.flatMap((window): Boundary[] => [
    { at: window.from, from: window.from, opening: true },
    { at: window.to, from: window.from, opening: false },
  ]).toSorted((left, right) => left.at - right.at)
  const waiting = messages.toSorted((left, right) => left.at - right.at)
  const waitingGroup = (group?.messages ?? []).toSorted((left, right) => left.at - right.at)
  let backlog: ChatLine[] = []
  let groupBacklog = false
  const timers = new Set<unknown>()
  const later = (callback: () => void, delayMs: number): void => {
    const handle = clock.setTimeout(() => {
      timers.delete(handle)
      callback()
    }, delayMs)
    timers.add(handle)
  }
  const people = group === undefined
    ? undefined
    : new Map<string, GroupPerson>([
        [
          name,
          { id: OWNER_ID, name, owner: true },
        ],
        ...group.members.map((member, index): [string, GroupPerson] => [
          member.name,
          {
            id: index + 2,
            name: member.name,
            owner: false,
          },
        ]),
      ])
  let calls = 0
  let asking = 0
  let seq = 0

  const replyDelay = (): number => REPLY_MIN_MS + Math.random() * (REPLY_MAX_MS - REPLY_MIN_MS)

  const occurrenceOf = (event: HeldEvent): EventOccurrence => {
    if (event.chat === 'direct') {
      return {
        _meta: {
          'ravu/owners': [
            String(OWNER_ID),
          ],
          'ravu/people': [
            String(OWNER_ID),
          ],
          'ravu/scene': SCENE,
        },
        cursor: String(event.seq),
        data: {
          chatId: OWNER_ID,
          messageId: event.seq,
          senderId: OWNER_ID,
          text: event.text,
        },
        eventId: String(event.seq),
        name: 'message',
        timestamp: new Date(event.at).toISOString(),
      }
    }
    return {
      _meta: {
        ...(event.owner && {
          'ravu/owners': [
            String(OWNER_ID),
          ],
        }),
        'ravu/people': [
          String(event.senderId),
        ],
        'ravu/scene': GROUP_SCENE,
      },
      cursor: String(event.seq),
      data: {
        chatId: GROUP_CHAT_ID,
        groupTitle: event.groupTitle,
        messageId: event.seq,
        rawText: event.rawText,
        senderId: event.senderId,
        senderName: event.senderName,
        text: event.rendered,
      },
      eventId: String(event.seq),
      name: 'message',
      timestamp: new Date(event.at).toISOString(),
    }
  }

  const check = ({ cursor }: EventCheckArgs): PollResult => {
    const after = cursor === null
      ? 0
      : Number.parseInt(cursor, 10)
    const events = held.filter(event => event.seq > after).map(occurrenceOf)
    while (held.length > 0 && held[0].seq <= after)
      held.shift()
    return {
      cursor: events.at(-1)?.cursor ?? cursor,
      events,
      hasMore: false,
      truncated: false,
    }
  }

  const say = (from: ChatLine['from'], text: string): void => {
    const at = clock.now()
    chat.push({ at, from, text })
    if (from === 'her')
      return
    seq += 1
    held.push({
      at,
      chat: 'direct',
      seq,
      text,
    })
  }

  const personOf = (from: string): GroupPerson => people!.get(from)!

  const sayGroup = (person: GroupPerson, text: string): void => {
    const at = clock.now()
    groupChat.push({ at, speaker: person.name, text })
    seq += 1
    held.push({
      at,
      chat: 'group',
      groupTitle: group!.name,
      owner: person.owner,
      rawText: text,
      rendered: `chat=${GROUP_SCENE} ${JSON.stringify(group!.name)} #${seq} ${JSON.stringify(person.name)} user=${person.id}${person.owner ? ' owner' : ''}: ${text}`,
      senderId: person.id,
      senderName: person.name,
      seq,
    })
  }

  const ask = async (awayWindow?: { from: number, to: number }): Promise<void> => {
    if (owner === undefined)
      return
    calls += 1
    asking += 1
    const text = await askOwner(owner.model, {
      ...(awayWindow !== undefined && {
        away: {
          from: format(awayWindow.from),
          to: format(awayWindow.to),
        },
      }),
      chat: [
        ...chat,
      ],
      name,
      persona: owner.persona,
      time: format(clock.now()),
    }).finally(() => {
      asking -= 1
    })
    if (text !== undefined)
      say('owner', text)
  }

  const askGroupMembersNow = async (): Promise<void> => {
    if (group === undefined || group.members.length === 0)
      return
    calls += 1
    asking += 1
    const lines = await askGroupMembers(group.model, {
      chat: [
        ...groupChat,
      ],
      group: {
        members: group.members,
        title: group.name,
      },
      time: format(clock.now()),
    }).finally(() => {
      asking -= 1
    })
    for (const line of lines)
      sayGroup(personOf(line.from), line.text)
  }

  const askOwnerInGroupNow = async (awayWindow?: { from: number, to: number }): Promise<void> => {
    if (group === undefined || owner === undefined)
      return
    calls += 1
    asking += 1
    const text = await askOwnerInGroup(owner.model, {
      ...(awayWindow !== undefined && {
        away: {
          from: format(awayWindow.from),
          to: format(awayWindow.to),
        },
      }),
      chat: [
        ...groupChat,
      ],
      group: {
        members: group.members,
        title: group.name,
      },
      name,
      persona: owner.persona,
      time: format(clock.now()),
    }).finally(() => {
      asking -= 1
    })
    if (text !== undefined)
      sayGroup(personOf(name), text)
  }

  const scheduleReply = (): void => {
    if (owner === undefined)
      return
    later(() => {
      void ask()
    }, replyDelay())
  }

  const scheduleGroupMembers = (): void => {
    if (group === undefined || group.members.length === 0)
      return
    later(() => {
      void askGroupMembersNow()
    }, replyDelay())
  }

  const scheduleGroupOwner = (): void => {
    if (group === undefined || owner === undefined)
      return
    if (isAway(away, clock.now())) {
      groupBacklog = true
      return
    }
    later(() => {
      void askOwnerInGroupNow()
    }, replyDelay())
  }

  const fromHer = (bubbles: readonly string[]): void => {
    const at = clock.now()
    const lines = bubbles.map((text): ChatLine => ({ at, from: 'her', text }))
    chat.push(...lines)
    if (isAway(away, at)) {
      backlog.push(...lines)
      return
    }
    scheduleReply()
  }

  const fromHerGroup = (bubbles: readonly string[]): void => {
    const at = clock.now()
    groupChat.push(...bubbles.map((text): GroupLine => ({ at, speaker: HER_NAME, text })))
    scheduleGroupMembers()
    scheduleGroupOwner()
  }

  const armBoundary = (): void => {
    const next = boundaries.find(boundary => boundary.at > clock.now())
    if (next === undefined)
      return
    later(() => {
      void (async (): Promise<void> => {
        if (!next.opening) {
          if (backlog.length > 0) {
            backlog = []
            await ask({ from: next.from, to: next.at })
          }
          if (groupBacklog) {
            groupBacklog = false
            await askOwnerInGroupNow({ from: next.from, to: next.at })
          }
        }
        armBoundary()
      })()
    }, next.at - clock.now())
  }

  const armMessage = (): void => {
    const next = waiting.shift()
    if (next === undefined)
      return
    later(() => {
      say('owner', next.text)
      armMessage()
    }, next.at - clock.now())
  }

  const armGroupMessage = (): void => {
    const next = waitingGroup.shift()
    if (next === undefined)
      return
    later(() => {
      const person = personOf(next.from)
      sayGroup(person, next.text)
      scheduleGroupMembers()
      if (!person.owner)
        scheduleGroupOwner()
      armGroupMessage()
    }, next.at - clock.now())
  }

  const createServer = (): McpServer => {
    const instructions = group === undefined
      ? `You are talking with ${name}, the owner, in one chat. What ${name} writes reaches you as a message event.`
      : `You have two chats: a direct chat with ${name}, the owner, and the group chat "${group.name}". What they write reaches you as a message event. Use send with chat "group" to talk in the group; otherwise send talks to ${name}.`
    const inputSchema = group === undefined
      ? z.looseObject({
          text: bubbleText.optional(),
        })
      : z.looseObject({
          chat: z.enum(['owner', 'group']).optional().describe('Which chat to send to. Defaults to owner.'),
          text: bubbleText.optional(),
        })
    const server = new McpServer({ name: SCENE, version: '0.0.0' }, {
      capabilities: { tools: {} },
      instructions,
    })
    server.registerTool('send', {
      description: group === undefined
        ? SEND_DESCRIPTION
        : GROUP_SEND_DESCRIPTION,
      inputSchema,
    }, async (input) => {
      if (input.text === undefined)
        return errorResult('Give text.')
      const bubbles = bubblesOf(input.text)
      if (group !== undefined && 'chat' in input && input.chat === 'group')
        fromHerGroup(bubbles)
      else
        fromHer(bubbles)
      return textResult('sent')
    })
    registerEvents(server.server, {
      events: [
        {
          check,
          description: group === undefined
            ? `A message from ${name} in the one chat.`
            : `A message from ${name} or a member of "${group.name}", in the direct chat or the group.`,
          name: 'message',
        },
      ],
      pollMs: POLL_MS,
    })
    return server
  }

  const handler = createMcpHandler(createServer, {
    onerror: error => stderr.write(`${SCENE}: ${errorMessageFrom(error)}\n`),
  })
  const http = Bun.serve({
    fetch: async request => new URL(request.url).pathname === '/mcp'
      ? handler.fetch(request)
      : new Response('Not found', { status: 404 }),
    hostname: '127.0.0.1',
    idleTimeout: 0,
    port: 0,
  })

  armBoundary()
  armMessage()
  armGroupMessage()

  return {
    busy: () => asking > 0 || held.length > 0,
    close: async () => {
      for (const handle of timers)
        clock.clearTimeout(handle)
      await http.stop(true)
    },
    ownerCalls: () => calls,
    url: `http://127.0.0.1:${http.port}/mcp`,
  }
}
