import type { AssistantMessage, LanguageModel, LanguageModelOptions, Message, StepStatus, TextEvent } from '@xsai/text'

export type Reply = (options: LanguageModelOptions) => Promise<ReadableStream<TextEvent>> | ReadableStream<TextEvent>

export const stream = (message: AssistantMessage, reason?: string, status: Exclude<StepStatus, 'failed'> = 'completed'): ReadableStream<TextEvent> => new ReadableStream({
  start: (controller) => {
    controller.enqueue({
      message,
      reason,
      status,
      type: 'step.end',
    })
    controller.close()
  },
})

export const say = (text: string): Reply => () => stream({
  content: [
    { text, type: 'text' },
  ],
  role: 'assistant',
}, 'stop')

export const toolCall = (name: string, callId: string, args = '{}') => ({
  arguments: args,
  callId,
  name,
  type: 'tool-call' as const,
})

export const call = (...names: string[]): Reply => () => stream({
  content: names.map(name => toolCall(name, `${name}-1`)),
  role: 'assistant',
}, 'tool_calls')

export const user = (content: string): Message => ({ content, role: 'user' })

export const scripted = (...replies: Reply[]): { inputs: Message[][], model: LanguageModel, options: LanguageModelOptions[] } => {
  const inputs: Message[][] = []
  const options: LanguageModelOptions[] = []
  return {
    inputs,
    model: async (request) => {
      inputs.push(structuredClone(request.input as Message[]))
      options.push(request)
      const reply = replies.shift()
      if (reply == null)
        throw new Error('the model was called more often than the script expected')
      return reply(request)
    },
    options,
  }
}
