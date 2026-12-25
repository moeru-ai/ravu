import type { Promisable } from '@xsai/shared'
import type { LanguageModel, Message, PostToolCall, PrepareStep, PreToolCall, StopCondition, TextEvent, Tool, ToolResultPart } from '@xsai/text'

import type { AttachmentStore } from '../attachments'
import type { ContextItem } from './context'
import type { Plugin, Ravu, TurnEndDetail } from './types'

import { errorMessageFrom } from '@moeru/std/error'
import { tryCatchAsync } from '@moeru/std/try-catch'
import { classify } from '@ravu/resilience'
import { streamText } from '@xsai/text'

import { resolveAttachments } from '../attachments'
import { messagesOf } from './context'
import { IDLE } from './idle'
import { answerLostCalls } from './lost-calls'
import { applyPostToolCallHooks, applyPreToolCallHooks } from './plugin-tools'

export interface RunTurnOptions {
  add: (...messages: Message[]) => Promise<void>
  attachments: AttachmentStore
  beforeEachStep: () => Promisable<void>
  commit: Ravu['commit']
  compact: (force: boolean) => Promise<void>
  context: readonly ContextItem[]
  controller: AbortController
  getTools: () => Tool[]
  instructions?: string
  model: LanguageModel
  plugins: readonly Plugin[]
  publish: (event: TextEvent) => Promise<void>
  stopWhen: StopCondition
  syncContext: () => Promisable<void>
}

const nothingToAnswer = Symbol('nothing to answer')
const wentIdle = Symbol('went idle')

const PLAIN_TEXT_REMINDER = '<system>Plain text reaches no one. Call a tool to reply or act, or call `idle` if you have nothing to do.</system>'

const hasToolCalls = (message: Message): boolean => {
  if (typeof message.content === 'string')
    return false
  return message.content.some(part => part.type === 'tool-call')
}

const hasPlainText = (message: Message): boolean => {
  if (typeof message.content === 'string')
    return message.content.trim().length > 0
  return message.content.some(part => part.type === 'text' && part.text.trim().length > 0)
}

const detailForCatch = (error: unknown, writeFailure: unknown, aborted: boolean): TurnEndDetail => {
  if (error === nothingToAnswer)
    return { status: 'empty' }
  if (error === wentIdle)
    return { status: 'done' }
  if (writeFailure != null)
    return { error: writeFailure, status: 'failed' }
  return aborted
    ? { status: 'aborted' }
    : { error, status: 'failed' }
}

const detailForResult = (result: StreamOutcome, unfinished: boolean, aborted: boolean): TurnEndDetail => {
  if ('error' in result)
    return { error: result.error, status: 'failed' }
  if (aborted)
    return { status: 'aborted' }
  return {
    status: unfinished ? 'stopped' : 'done',
  }
}

const shouldRetryPlainText = (
  result: StreamOutcome,
  active: boolean,
): result is StreamOutcome & { droppedMessage: Message } =>
  active
  && !('error' in result)
  && result.toolCallSteps === 0
  && result.droppedMessage != null
  && hasPlainText(result.droppedMessage)

interface StreamOutcome {
  droppedMessage?: Message
  error?: unknown
  toolCallSteps: number
}

const consumeStream = async (
  stream: ReadableStream<TextEvent>,
  add: (...messages: Message[]) => Promise<void>,
  commitStep: (event: Extract<TextEvent, { type: 'step.end' }>) => Promise<void>,
  publish: (event: TextEvent) => Promise<void>,
  dropPlainText: boolean,
): Promise<StreamOutcome> => {
  let error: unknown
  let hasError = false
  let droppedMessage: Message | undefined
  let toolCallSteps = 0
  for await (const event of stream) {
    if (event.type === 'step.start')
      continue
    if (event.type === 'step.end') {
      if (event.status === 'failed') {
        error = event.error
        hasError = true
      }
      else if (event.status === 'cancelled') {
        error = new Error('The provider cancelled the step.')
        hasError = true
      }
      else if (hasToolCalls(event.message)) {
        toolCallSteps += 1
        await add(event.message)
      }
      else if (dropPlainText) {
        droppedMessage = event.message
      }
      else {
        await add(event.message)
      }
      await commitStep(event)
    }
    await publish(event)
  }
  return hasError
    ? { droppedMessage, error, toolCallSteps }
    : { droppedMessage, toolCallSteps }
}

export const runTurn = async ({
  add,
  attachments,
  beforeEachStep,
  commit,
  compact,
  context,
  controller,
  getTools,
  instructions,
  model,
  plugins,
  publish,
  stopWhen,
  syncContext,
}: RunTurnOptions): Promise<TurnEndDetail> => {
  let writeFailure: unknown
  let unfinished = false
  let idled = false
  let ephemeral: Message[] = []

  const storeResult = async (result: ToolResultPart): Promise<void> => {
    try {
      await add({
        content: [result],
        role: 'user',
      })
    }
    catch (error) {
      writeFailure = error
      controller.abort(error)
      throw error
    }
  }

  const commitStep = async (event: Extract<TextEvent, { type: 'step.end' }>): Promise<void> => {
    await commit([
      {
        data: {
          model: event.model,
          reason: event.reason,
          status: event.status,
          usage: event.usage,
        },
        kind: 'step',
      },
    ])
  }

  const prepareStep: PrepareStep = async (options) => {
    if (idled)
      throw wentIdle
    await beforeEachStep()

    const last = messagesOf(context).at(-1)
    if (options.stepNumber === 0 && (last == null || last.role === 'assistant'))
      throw nothingToAnswer

    await compact(false)
    await syncContext()
    const base = messagesOf(context)
    const inputMessages = options.stepNumber === 0 && ephemeral.length > 0
      ? [
          ...base,
          ...ephemeral,
        ]
      : base
    return {
      input: resolveAttachments(attachments, [
        ...(instructions === undefined || instructions === ''
          ? []
          : [
              { content: instructions, role: 'system' } as const,
            ]),
        ...inputMessages,
      ]),
      tools: getTools(),
    }
  }

  const preToolCall: PreToolCall = async (call, options) => {
    if (call.name === IDLE)
      idled = true
    const outcome = await tryCatchAsync(async () => applyPreToolCallHooks(plugins, call, options))
    if (outcome.data == null) {
      const skipped: ToolResultPart = {
        callId: call.callId,
        isError: true,
        output: `The tool did not run: ${errorMessageFrom(outcome.error)}`,
        type: 'tool-result',
      }
      await storeResult(skipped)
      return skipped
    }
    if (outcome.data.type === 'tool-result') {
      await storeResult(outcome.data)
      return outcome.data
    }
    return outcome.data
  }

  const postToolCall: PostToolCall = async (result, options) => {
    const outcome = await tryCatchAsync(async () => applyPostToolCallHooks(plugins, result, options))
    const final: ToolResultPart = outcome.data ?? {
      callId: result.callId,
      isError: true,
      output: `The tool ran, but its result is unavailable: ${errorMessageFrom(outcome.error)}`,
      type: 'tool-result',
    }
    await storeResult(final)
    return final
  }

  const streamOnce = async (dropPlainText: boolean): Promise<StreamOutcome> => consumeStream(streamText(model, {
    input: instructions === undefined || instructions === ''
      ? []
      : [
          { content: instructions, role: 'system' },
        ],
    postToolCall,
    prepareStep,
    preToolCall,
    signal: controller.signal,
    stopWhen: (step) => {
      const stop = stopWhen(step)
      unfinished = stop && (step.step.toolCalls.length > 0 || step.step.reason === 'pause_turn')
      return stop
    },
  }), add, commitStep, publish, dropPlainText)

  const attempt = async (dropPlainText: boolean): Promise<StreamOutcome> => {
    const outcome = await tryCatchAsync(async () => streamOnce(dropPlainText))
    if (outcome.data != null)
      return outcome.data
    if (classify(outcome.error) === 'overflow')
      return { error: outcome.error, toolCallSteps: 0 }
    throw outcome.error
  }

  try {
    const lost = answerLostCalls(messagesOf(context))
    if (lost.length > 0)
      await add(...lost)

    const dropPlainText = getTools().some(tool => tool.name.endsWith('__send'))
    let result = await attempt(dropPlainText)
    if ('error' in result && classify(result.error) === 'overflow') {
      unfinished = false
      await compact(true)
      result = await attempt(dropPlainText)
    }

    if (shouldRetryPlainText(result, dropPlainText && !controller.signal.aborted && !unfinished && !idled)) {
      ephemeral = [
        result.droppedMessage,
        { content: PLAIN_TEXT_REMINDER, role: 'user' },
      ]
      result = await attempt(dropPlainText)
      ephemeral = []
    }

    return detailForResult(result, unfinished, controller.signal.aborted)
  }
  catch (error) {
    return detailForCatch(error, writeFailure, controller.signal.aborted)
  }
}
