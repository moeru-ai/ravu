import type { Entry } from '@ravu/journal'
import type { Content, Message, ToolResultPartContent } from '@xsai/text'

import { formatMoment, isNote } from '@ravu/core'

export interface TranscriptLine {
  seq: number
  text: string
}

export interface TranscriptPart {
  text: string
  through: number
}

export const PART_LIMIT = 60_000

export const NIGHT_LIMIT = 200_000

const RESULT_LIMIT = 2_000

const resultText = (output: string | ToolResultPartContent[]): string => typeof output === 'string'
  ? output
  : output.flatMap(part => part.type === 'text'
      ? [part.text]
      : []).join('\n')

const line = (label: string, entry: Entry, time: string, text: string): TranscriptLine => ({
  seq: entry.seq,
  text: `${label} #${entry.seq} ${time}: ${text}`,
})

const partLine = (part: Content, entry: Entry<'message'>, time: string, names: Map<string, string>): TranscriptLine | undefined => {
  switch (part.type) {
    case 'audio':
    case 'file':
    case 'image':
    case 'provider':
    case 'reasoning':
      return undefined
    case 'refusal':
      return line('YOU', entry, time, part.refusal)
    case 'text':
      return isNote(part.text)
        ? undefined
        : line(entry.data.role === 'assistant'
            ? 'YOU'
            : 'EVENT', entry, time, part.text)
    case 'tool-call':
      names.set(part.callId, part.name)
      return line(`TOOL CALL ${part.name}`, entry, time, part.arguments)
    case 'tool-result': {
      const name = names.get(part.callId) ?? 'tool'
      return line(`TOOL RESULT ${name}`, entry, time, resultText(part.output).slice(0, RESULT_LIMIT))
    }
  }
}

const messageLines = (entry: Entry<'message'>, time: string, names: Map<string, string>): TranscriptLine[] => {
  const content: Message['content'] = entry.data.content
  if (typeof content === 'string') {
    return isNote(content) || content === ''
      ? []
      : [
          line(entry.data.role === 'assistant'
            ? 'YOU'
            : 'EVENT', entry, time, content),
        ]
  }
  return content.flatMap(part => partLine(part, entry, time, names) ?? [])
}

export const renderTranscript = (entries: readonly Entry[], timeZone: string): TranscriptLine[] => {
  const formatTime = formatMoment(timeZone)
  const names = new Map<string, string>()
  return entries.flatMap((entry) => {
    const time = formatTime.format(entry.at)
    if (entry.kind === 'message')
      return messageLines(entry, time, names)
    return []
  })
}

export const splitTranscript = (lines: readonly TranscriptLine[]): TranscriptPart[] => {
  let text = ''
  const boundaries: number[] = []
  const seqs: number[] = []
  for (const line of lines) {
    if (text !== '')
      text += '\n'
    text += line.text
    boundaries.push(text.length)
    seqs.push(line.seq)
  }

  const parts: TranscriptPart[] = []
  let start = 0
  while (start < text.length && start < NIGHT_LIMIT) {
    const end = Math.min(start + PART_LIMIT, text.length, NIGHT_LIMIT)
    const index = boundaries.findLastIndex(boundary => boundary <= end && boundary > start)
    const cut = index === -1
      ? end
      : boundaries[index]
    parts.push({
      text: text.slice(start, cut),
      through: index === -1
        ? parts.at(-1)?.through ?? 0
        : seqs[index],
    })
    start = cut
  }
  return parts
}
