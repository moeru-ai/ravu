import type { CallToolResult, McpServer } from '@modelcontextprotocol/server'

import type { ToolContext } from './context'

import { errorResult, textResult } from '@ravu/mcp-events'
import { z } from 'zod'

import { renderSearchLine } from '../render'
import { sceneId, sceneRef } from '../scene'
import { matchExpression } from '../search-text'

const SEARCH_LIMIT = 20

const parseTime = (value: string, edge: 'end' | 'start'): number | undefined => {
  const clock = edge === 'end'
    ? '23:59:59.999'
    : '00:00:00.000'
  const time = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? Date.parse(`${value}T${clock}Z`)
    : Date.parse(value)
  return Number.isNaN(time)
    ? undefined
    : time
}

type ReadTime = { error: CallToolResult } | { time?: number }

const readTime = (value: string | undefined, edge: 'end' | 'start'): ReadTime => {
  if (value === undefined)
    return {}
  const time = parseTime(value, edge)
  return time === undefined
    ? {
        error: errorResult(`Cannot read ${JSON.stringify(value)} as a time.`),
      }
    : { time }
}

export const registerSearch = (server: McpServer, { config, store }: ToolContext): void => {
  server.registerTool('search', {
    description: 'Search every message ravugram has received, in every chat, by keyword.',
    inputSchema: z.strictObject({
      chat_id: sceneRef.optional().describe('Limit the search to one chat, or to one forum topic as `<chat id>:<topic id>`.'),
      limit: z.number().int().min(1).max(50).optional().describe(`The most hits to return. Defaults to ${SEARCH_LIMIT}.`),
      query: z.string().describe('The words to look for.'),
      reply_to: z.number().int().optional().describe('Limit the search to the reply chain of this message. Needs chat_id.'),
      sender: z.string().optional().describe('Limit the search to a name the sender used, including one they used before renaming.'),
      since: z.string().optional().describe('An ISO 8601 time in UTC, or a date such as 2026-11-05 for the whole of that day.'),
      until: z.string().optional().describe('An ISO 8601 time in UTC, or a date such as 2026-11-05 for the whole of that day.'),
    }),
  }, async ({ chat_id, limit, query, reply_to, sender, since, until }) => {
    const expression = matchExpression(query)
    if (expression === undefined)
      return errorResult(`There is no word to search for in ${JSON.stringify(query)}.`)
    if (reply_to !== undefined && chat_id === undefined)
      return errorResult('Give chat_id with reply_to, because a reply chain lives in one chat.')
    const sinceTime = readTime(since, 'start')
    if ('error' in sinceTime)
      return sinceTime.error
    const untilTime = readTime(until, 'end')
    if ('error' in untilTime)
      return untilTime.error
    const scene = chat_id === undefined
      ? undefined
      : sceneId(chat_id)
    const hits = store.search.findMessages({
      expression,
      limit: limit ?? SEARCH_LIMIT,
      ...(scene !== undefined && { scene }),
      ...(sender !== undefined && { sender }),
      ...(sinceTime.time !== undefined && { since: sinceTime.time }),
      ...(untilTime.time !== undefined && { until: untilTime.time }),
      ...(reply_to !== undefined && scene !== undefined && {
        replyTo: { messageId: reply_to, scene },
      }),
    })
    if (hits.length === 0)
      return textResult(`No message matches ${JSON.stringify(query)}.`)
    return textResult(hits.map(message => renderSearchLine(message, config.ownerUserId)).join('\n'))
  })
}
