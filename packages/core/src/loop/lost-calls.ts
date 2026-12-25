import type { Message, ToolCallPart, ToolResultPart } from '@xsai/text'

export const LOST_RESULT = 'The result is unknown: this may not have run, or it may have been cut off before it finished. It will not run again.'

export type Outcome = 'confirmed' | 'failed' | 'unknown'

export const outcomeOf = (result: ToolResultPart): Outcome => {
  if (result.isError !== true)
    return 'confirmed'
  return typeof result.output === 'string'
    && (result.output === LOST_RESULT || result.output.endsWith(`: ${LOST_RESULT}`))
    ? 'unknown'
    : 'failed'
}

const lostResultFor = (call: ToolCallPart): Message => ({
  content: [
    {
      callId: call.callId,
      isError: true,
      output: LOST_RESULT,
      type: 'tool-result',
    },
  ],
  role: 'user',
})

export const answerLostCalls = (messages: readonly Message[]): Message[] => {
  const lastAssistantIndex = messages.findLastIndex(message => message.role === 'assistant')
  const lastAssistant = messages[lastAssistantIndex]
  if (lastAssistant == null || typeof lastAssistant.content === 'string')
    return []

  const answeredCallIds = new Set<string>()
  for (const message of messages.slice(lastAssistantIndex + 1)) {
    if (typeof message.content === 'string')
      continue
    for (const part of message.content) {
      if (part.type === 'tool-result')
        answeredCallIds.add(part.callId)
    }
  }

  const lastParts: readonly { type: string }[] = lastAssistant.content
  return lastParts
    .filter((part): part is ToolCallPart => part.type === 'tool-call')
    .filter(call => !answeredCallIds.has(call.callId))
    .map(lostResultFor)
}
