import type { Plugin } from './types'

const THRESHOLDS = new Set([3, 5, 8])

export const repeatReminder = (): Plugin => {
  const calls = new Map<string, { arguments: string, name: string }>()
  let previous: string | undefined
  let repeats = 0

  return {
    name: 'ravu/repeat-reminder',
    postToolCall: (result) => {
      const call = calls.get(result.callId)
      if (call == null)
        return result
      calls.delete(result.callId)

      const signature = `${call.name}\n${call.arguments}`
      repeats = signature === previous
        ? repeats + 1
        : 1
      previous = signature
      if (!THRESHOLDS.has(repeats))
        return result

      const reminder = `\n\nReminder: you have called ${call.name} with identical arguments ${repeats} times. The calls made no progress. Change your approach or finish.`
      return {
        ...result,
        output: typeof result.output === 'string'
          ? result.output + reminder
          : [
              ...result.output,
              { text: reminder, type: 'text' },
            ],
      }
    },
    preToolCall: (call) => {
      calls.set(call.callId, {
        arguments: call.arguments,
        name: call.name,
      })
    },
    setup: (ravu) => {
      ravu.on('turn', (entry) => {
        if (entry.data.phase !== 'start')
          return
        calls.clear()
        previous = undefined
        repeats = 0
      })
    },
  }
}
