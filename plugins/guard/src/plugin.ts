import type { Clock, Plugin } from '@ravu/core'
import type { Journal } from '@ravu/journal'
import type { DecisionModel } from '@xsai/decide'
import type { ToolCallPart, ToolResultPart } from '@xsai/text'

import type { ShellCall, Verdict } from './classifier'

import { execCommandInputSchema, writeStdinInputSchema } from '@ravu/plugin-shell'

import { createClassifier } from './classifier'
import { isReadOnly } from './safe'

const RECENT_CALLS = 10

export interface Guard {
  plugin: Plugin
}

export interface GuardOptions {
  clock: Clock
  decision: DecisionModel
  journal: Pick<Journal, 'query'>
  workspace: string | undefined
}

const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text)
  }
  catch {
    return undefined
  }
}

const shellTool = (name: string): 'exec_command' | 'write_stdin' | undefined =>
  name === 'exec_command' || name === 'write_stdin'
    ? name
    : undefined

const textOf = (result: ToolResultPart): string =>
  typeof result.output === 'string'
    ? result.output
    : result.output.map(part => (part.type === 'text'
        ? part.text
        : '')).join('\n')

const refusal = (callId: string, verdict: Exclude<Verdict, { type: 'allow' }>): ToolResultPart => ({
  callId,
  output: (verdict.type === 'unanswered'
    ? [
        'Not run: the guard could not judge this call.',
        'That alone does not mean the call is unsafe. You may retry it once, or ask the owner in plain words.',
      ]
    : [
        verdict.reason === undefined
          ? 'Refused.'
          : `Refused: ${verdict.reason}`,
        'Find a safer way to get what you need, and do not work around this refusal.',
        'You may ask the owner in plain words, and their answer is what the classifier reads next.',
      ]).join('\n'),
  type: 'tool-result',
})

export const createGuard = ({ clock, decision, journal, workspace }: GuardOptions): Guard => {
  const sessions = new Map<string, ShellCall>()
  const calls = new Map<string, { sessionId?: string, shell: ShellCall }>()
  const recent: ShellCall[] = []

  const remember = (shell: ShellCall): void => {
    recent.push(shell)
    if (recent.length > RECENT_CALLS)
      recent.shift()
  }

  const callOf = (call: ToolCallPart): undefined | { sessionId?: string, shell: ShellCall } => {
    const tool = shellTool(call.name)
    if (tool === undefined)
      return undefined
    const input = jsonOf(call.arguments)
    if (tool === 'exec_command') {
      const parsed = execCommandInputSchema.safeParse(input)
      if (!parsed.success) {
        return {
          shell: {
            command: call.arguments,
            workdir: workspace ?? '.',
          },
        }
      }
      return {
        shell: {
          command: parsed.data.cmd,
          ...(parsed.data.stdin !== undefined && { text: parsed.data.stdin }),
          workdir: parsed.data.workdir ?? workspace ?? '.',
        },
      }
    }
    const parsed = writeStdinInputSchema.safeParse(input)
    const sessionId = parsed.success
      ? parsed.data.session_id
      : undefined
    const text = parsed.success
      ? parsed.data.input ?? ''
      : call.arguments
    const session = sessionId === undefined
      ? undefined
      : sessions.get(sessionId)
    if (session === undefined) {
      return {
        ...(sessionId !== undefined && { sessionId }),
        shell: {
          command: '',
          note: sessionId === undefined
            ? 'She sends input to a shell session without a name, so the guard does not know its command.'
            : `She sends input to session '${sessionId}', which the guard does not know, so its command is unknown.`,
          text,
          workdir: workspace ?? '.',
        },
      }
    }
    return {
      sessionId,
      shell: {
        ...session,
        text,
      },
    }
  }

  const classifier = createClassifier({
    clock,
    decision,
    journal,
  })

  const plugin: Plugin = {
    name: 'ravu/guard',
    postToolCall: (result) => {
      const record = calls.get(result.callId)
      if (record === undefined) {
        return
      }
      calls.delete(result.callId)
      const text = textOf(result)
      if (record.sessionId !== undefined && !text.includes('[running;'))
        sessions.delete(record.sessionId)
      const running = /\[running; session id: ([^\]]+)\]/.exec(text)
      if (running !== null && result.isError !== true)
        sessions.set(running[1], record.shell)
    },
    preToolCall: async (call) => {
      const record = callOf(call)
      if (record === undefined) {
        return
      }
      const { shell } = record
      if (shellTool(call.name) === 'exec_command' && shell.text === undefined && isReadOnly(shell.command)) {
        remember(shell)
        calls.set(call.callId, record)
        return
      }
      const verdict = await classifier.judge(shell, recent)
      remember(shell)
      if (verdict.type !== 'allow')
        return refusal(call.callId, verdict)
      calls.set(call.callId, record)
    },
  }

  return { plugin }
}
