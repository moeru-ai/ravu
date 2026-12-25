import type { Entry, Journal } from '@ravu/journal'
import type { LanguageModel, Message, Tool, Usage } from '@xsai/text'

import type { AttachmentStore } from '../attachments'
import type { CompactionData } from '../journal/entries'
import type { ContextItem } from './context'
import type { Ravu } from './types'

import { collect, maxSteps, streamText } from '@xsai/text'

import { resolveAttachments } from '../attachments'
import { boundaryItems, isErased, isResultMessage, messagesOf } from './context'
import { isContextMessage } from './plugin-context'
import { estimateTokens } from './tokens'

export interface CompactionOptions {
  attachments: AttachmentStore
  commit: Ravu['commit']
  context: ContextItem[]
  instructions?: string
  journal: Pick<Journal, 'erase' | 'query'>
  model: LanguageModel
  tools: () => Tool[]
  window: number
}

export interface Compactor {
  compact: (force: boolean) => Promise<boolean>
  observe: (usage: Usage) => void
  rewrite: (compactions: readonly Entry<'compaction'>[], firstKeptSeq: number) => Promise<void>
}

const THRESHOLD = 0.85
const KEEP_TOKENS = 20_000
const SUMMARY_REQUEST = 'Summarize everything above for your own future use: what happened, who was involved, what is still open, and anything you would need to keep acting well. Leave out how you write and speak and any running joke, since your instructions set your voice. Write only the summary.'

const keepIndex = (items: readonly ContextItem[], budget: number): number => {
  let kept = 0
  let index = items.length
  while (index > 0) {
    const next = kept + estimateTokens([items[index - 1].message])
    if (next > budget)
      break
    kept = next
    index -= 1
  }
  if (index === items.length)
    index = Math.max(0, items.length - 1)
  while (index > 0 && isResultMessage(items[index].message))
    index -= 1
  return index
}

const chunksOf = (messages: readonly Message[], budget: number): Message[][] => {
  const chunks: Message[][] = []
  let current: Message[] = []
  let tokens = 0
  for (const message of messages) {
    const next = estimateTokens([message])
    if (current.length > 0 && tokens + next > budget && !isResultMessage(message)) {
      chunks.push(current)
      current = []
      tokens = 0
    }
    current.push(message)
    tokens += next
  }
  if (current.length > 0)
    chunks.push(current)
  return chunks
}

export const createCompaction = ({ attachments, commit, context, instructions, journal, model, tools, window }: CompactionOptions): Compactor => {
  const budget = Math.min(KEEP_TOKENS, Math.floor(window / 2))
  const partBudget = Math.max(1, Math.floor(window * THRESHOLD))
  let measured: undefined | { last: ContextItem | undefined, tokens: number }

  const observe = (usage: Usage): void => {
    measured = {
      last: context.at(-1),
      tokens: usage.inputTokens + usage.outputTokens,
    }
  }

  const contextTokens = (): number => {
    const index = measured?.last === undefined
      ? -1
      : context.lastIndexOf(measured.last)
    return measured === undefined || index === -1
      ? estimateTokens(messagesOf(context))
      : measured.tokens + estimateTokens(messagesOf(context.slice(index + 1)))
  }

  const summarize = async (messages: readonly Message[]): Promise<string> => {
    const parts: string[] = []
    for (const chunk of chunksOf(messages, partBudget)) {
      const result = await collect(streamText(model, {
        input: resolveAttachments(attachments, [
          ...(instructions === undefined || instructions === ''
            ? []
            : [
                { content: instructions, role: 'system' } as const,
              ]),
          ...chunk,
          { content: SUMMARY_REQUEST, role: 'user' },
        ]),
        preToolCall: call => ({
          callId: call.callId,
          isError: true,
          output: 'You are writing a summary and cannot use tools.',
          type: 'tool-result',
        }),
        stopWhen: maxSteps(1),
        tools: tools(),
      }))
      parts.push(result.text.trim())
    }
    return parts.filter(part => part !== '').join('\n\n')
  }

  const compact = async (force: boolean): Promise<boolean> => {
    const items = [...context]
    const tokens = contextTokens()
    if (!force && tokens <= window * THRESHOLD)
      return false
    const scale = Math.max(1, tokens / Math.max(1, estimateTokens(messagesOf(items))))
    const index = keepIndex(items, budget / scale)
    if (index === 0)
      return false
    const kept = items.slice(index).filter(item => !isContextMessage(item.message))
    const firstKept = kept.find(item => item.seq !== undefined)
    if (firstKept?.seq === undefined)
      return false
    const summary = await summarize(items.slice(0, index).map(item => item.message))
    if (summary === '')
      return false
    const [entry] = await commit([
      {
        data: { firstKeptSeq: firstKept.seq, summary },
        kind: 'compaction',
      },
    ]) as Entry<'compaction'>[]
    context.splice(0, context.length, ...boundaryItems({
      boundary: entry.seq,
      card: instructions,
      messages: kept,
      summary,
    }))
    measured = undefined
    return true
  }

  const rewrite = async (compactions: readonly Entry<'compaction'>[], firstKeptSeq: number): Promise<void> => {
    const messages = await journal.query({
      beforeSeq: firstKeptSeq,
      kinds: ['message'],
    })
    const summary = await summarize(messages.flatMap(entry => isErased(entry.data)
      ? []
      : [entry.data]))
    for (const compaction of compactions) {
      await journal.erase(compaction.id, {
        firstKeptSeq: compaction.data.firstKeptSeq,
        summary: '',
      } satisfies CompactionData)
    }
    await commit([
      {
        data: { firstKeptSeq, summary },
        kind: 'compaction',
      },
    ])
  }

  return { compact, observe, rewrite }
}
