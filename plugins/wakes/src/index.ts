import type { Clock, Plugin, PluginModule, Ravu } from '@ravu/core'
import type { Journal, NewEntry } from '@ravu/journal'

import type { DueRun, MissedRule, PendingWake, WakeSetData, WakeState } from './state'

import { errorMessageFrom } from '@moeru/std/error'
import { createTimer, systemNoteLine } from '@ravu/core'
import { shellKey } from '@ravu/plugin-shell'
import { tool } from '@xsai/text'
import { escapeText } from 'entities'
import { optional } from 'injeca'
import { z } from 'zod'

import { dueRun, foldWakes } from './state'
import { parseWakeWhen, WAKE_FORMS, wakeTimeFormat } from './time'

export { foldWakes } from './state'
export type { PendingWake, WakeData, WakeSetData, WakeState } from './state'

interface Firing {
  entries: NewEntry[]
  notice?: { fired: string, line: string, occurrence: number }
}

const wakeCreateInput = (timeZone: string) => z.strictObject({
  check: z.string().optional().describe('A shell command to run in your Workspace before this Wake fires. You are woken only when its output differs from the last run, and then you see both outputs.'),
  note: z.string().describe('Why you set this Wake, in your own words. The note comes back when it fires.'),
  when: z.string().describe(`When it fires: ${WAKE_FORMS} Local times use ${timeZone}. A repeat first fires at its next occurrence.`),
})

const wakeDeleteInputSchema = z.strictObject({
  id: z.string().describe('The Wake id, such as w-3b2f9c1a.'),
})

const wakeOptionsSchema = z.strictObject({
  missed: z.enum(['once', 'skip']).default('once'),
})

interface WakesOptions {
  clock: Clock
  journal: Pick<Journal, 'query'>
  missed?: MissedRule
  run?: (command: string) => Promise<string>
  timeZone: string
}

const WAKE_RULES = [
  'Only a Capability event or a Wake you set wakes you.',
  'Your day is yours to plan.',
  'A Wake carries a note and is not a duty to speak. You may stay silent when it arrives.',
  'A Cron is a Wake that repeats. A Cron may carry a check, a shell command in your Workspace: it wakes you only when the output changes, and then you see both outputs.',
  'Create a Wake with wake_create, see pending Wakes and Crons with wake_list, and remove one with wake_delete. To change one, delete it and create another.',
].join('\n')

const runCount = (runs: number): string => {
  const noun = runs === 1
    ? 'run'
    : 'runs'
  return `${runs} ${noun}`
}

const pendingBlock = (wakes: readonly PendingWake[]): string => {
  if (wakes.length === 0)
    return systemNoteLine('wakes', 'No pending Wakes or Crons.')
  const next = wakes.toSorted((a, b) => a.nextAt - b.nextAt)[0]
  const formatTime = wakeTimeFormat(next.timeZone)
  const missedRuns = wakes.reduce((total, wake) => total + (wake.missedRuns ?? 0), 0)
  const missed = missedRuns === 0
    ? ''
    : `; missed ${runCount(missedRuns)} while off`
  const count = wakes.length === 1
    ? '1 pending Wake or Cron'
    : `${wakes.length} pending Wakes and Crons`
  return systemNoteLine('wakes', `${count}. Next: ${next.id} at ${formatTime.format(next.nextAt)}: ${escapeText(next.note)}${missed}`)
}

const listWakeText = (wakes: readonly PendingWake[]): string => wakes.length === 0
  ? 'No pending Wakes or Crons.'
  : wakes.toSorted((a, b) => a.nextAt - b.nextAt).map((wake) => {
      const formatTime = wakeTimeFormat(wake.timeZone)
      const repeat = wake.repeat === undefined
        ? ''
        : `; repeats ${wake.repeat}`
      const check = wake.check === undefined
        ? ''
        : `; check: ${escapeText(wake.check)}`
      return `- ${wake.id}: next at ${formatTime.format(wake.nextAt)}${repeat}; note: ${escapeText(wake.note)}${check}`
    }).join('\n')

const noticeLine = (wake: PendingWake, occurrence: number, missedRuns: number, output: undefined | { before: string, now: string }, formatTime: Intl.DateTimeFormat): string => {
  const line = [`- ${wake.id} was due at ${formatTime.format(occurrence)}.`]
  const note = /[.!?。！？]$/u.test(wake.note)
    ? `Note: ${wake.note}`
    : `Note: ${wake.note}.`
  if (wake.repeat === undefined) {
    line.push(note, 'It does not repeat.')
  }
  else {
    const last = wake.lastFiredAt === undefined
      ? 'It has not fired before.'
      : `It last fired at ${formatTime.format(wake.lastFiredAt)}.`
    line.push(`It repeats ${wake.repeat}.`)
    line.push(last)
    line.push(note)
  }
  if (missedRuns > 0) {
    const count = runCount(missedRuns)
    line.push(`Missed ${count} while off.`)
  }
  const sentence = line.join(' ')
  return output === undefined
    ? sentence
    : `${sentence}\n  Check output: ${output.now}\n  Previous output: ${output.before}`
}

const nextSet = (wake: PendingWake, nextAt: number, output: string | undefined, timeZone: string): WakeSetData => {
  const lastOutput = output ?? wake.lastOutput
  return {
    ...(wake.check === undefined
      ? {}
      : { check: wake.check }),
    id: wake.id,
    ...(lastOutput === undefined
      ? {}
      : { lastOutput }),
    nextAt,
    note: wake.note,
    phase: 'set',
    ...(wake.repeat === undefined
      ? {}
      : { repeat: wake.repeat }),
    timeZone,
  }
}

const firingOf = async (wake: PendingWake, decision: DueRun, missed: boolean, timeZone: string, check: (command: string) => Promise<string>, formatTime: Intl.DateTimeFormat): Promise<Firing> => {
  if (!decision.fire) {
    return {
      entries: [
        {
          data: {
            ...nextSet(wake, decision.nextAt, undefined, timeZone),
            missedRuns: decision.missedRuns,
          },
          key: `wake-skipped:${wake.id}:${wake.nextAt}`,
          kind: 'wake',
        },
      ],
    }
  }
  const output = wake.check === undefined
    ? undefined
    : await check(wake.check)
  const fired = crypto.randomUUID()
  const entries: NewEntry[] = [
    {
      data: {
        id: wake.id,
        occurrence: decision.occurrence,
        phase: 'fired',
        source: missed
          ? 'missed'
          : 'on-time',
      },
      id: fired,
      key: `wake-fired:${wake.id}:${decision.occurrence}`,
      kind: 'wake',
    },
  ]
  if (wake.repeat !== undefined && decision.nextAt !== undefined) {
    entries.push({
      data: nextSet(wake, decision.nextAt, output, timeZone),
      key: `wake-next:${wake.id}:${decision.occurrence}`,
      kind: 'wake',
    })
  }
  const change = output !== undefined && wake.lastOutput !== undefined && output !== wake.lastOutput
    ? { before: wake.lastOutput, now: output }
    : undefined
  if (output !== undefined && change === undefined)
    return { entries }
  return {
    entries,
    notice: {
      fired,
      line: noticeLine(wake, decision.occurrence, decision.missedRuns, change, formatTime),
      occurrence: decision.occurrence,
    },
  }
}

const heading = (missed: boolean, count: number): string => {
  if (missed)
    return 'These Wakes came due while ravu was down:'
  return count === 1
    ? 'A Wake is due:'
    : 'Wakes are due:'
}

const createdWake = (request: z.infer<ReturnType<typeof wakeCreateInput>>, now: number, timeZone: string): WakeSetData => {
  const { check, note, when } = request
  const parsed = parseWakeWhen(when, now, timeZone)
  return {
    ...(check === undefined
      ? {}
      : { check }),
    id: `w-${crypto.randomUUID().slice(0, 8)}`,
    nextAt: parsed.nextAt,
    note,
    phase: 'set',
    ...(parsed.repeat === undefined
      ? {}
      : { repeat: parsed.repeat }),
    timeZone,
  }
}

export const wakes = ({ clock, journal, missed: missedRule = 'once', run, timeZone }: WakesOptions): Plugin => {
  const formatTime = wakeTimeFormat(timeZone)
  const wakeCreateInputSchema = wakeCreateInput(timeZone)
  let commit: Ravu['commit']
  let firing = false
  const timer = createTimer(clock)

  const states = async (): Promise<WakeState[]> => foldWakes(await journal.query({
    kinds: ['wake'],
  }))

  const pending = async (): Promise<PendingWake[]> => (await states())
    .filter((wake): wake is Extract<WakeState, { phase: 'pending' }> => wake.phase === 'pending')

  const checkOutput = async (command: string): Promise<string> => {
    if (run === undefined)
      return 'Your Workspace is not running, so the check could not run.'
    try {
      return (await run(command)).trim()
    }
    catch (error) {
      return `The check failed: ${errorMessageFrom(error)}`
    }
  }

  const fire = async (duringRestart: boolean): Promise<void> => {
    if (firing)
      return
    firing = true
    try {
      const now = clock.now()
      const due = (await pending()).flatMap((wake) => {
        const decision = dueRun(wake, now, timeZone, missedRule)
        return decision === undefined
          ? []
          : [
              { decision, wake },
            ]
      })
      if (due.length === 0)
        return
      const entries: NewEntry[] = []
      const notices: { fired: string, line: string, occurrence: number }[] = []
      for (const { decision, wake } of due) {
        const result = await firingOf(wake, decision, duringRestart, timeZone, checkOutput, formatTime)
        entries.push(...result.entries)
        if (result.notice !== undefined)
          notices.push(result.notice)
      }
      if (notices.length > 0) {
        entries.push({
          causedBy: notices.map(notice => notice.fired),
          data: {
            occurredAt: Math.min(...notices.map(notice => notice.occurrence)),
            text: `${heading(duringRestart, notices.length)}\n${notices.map(notice => notice.line).join('\n')}`,
          },
          key: `wake-notice:${due.map(({ wake }) => `${wake.id}:${wake.nextAt}`).join(':')}`,
          kind: 'event',
        })
      }
      await commit(entries)
    }
    finally {
      firing = false
    }
  }

  const arm = async (): Promise<void> => {
    timer.clear()
    const wakes = await pending()
    if (wakes.length === 0)
      return
    timer.arm(Math.min(...wakes.map(wake => wake.nextAt)), () => {
      void fire(false).then(arm).catch(error => console.warn('[ravu] failed to fire a Wake:', errorMessageFrom(error)))
    })
  }

  const wakeCreate = tool({
    description: 'Create a Wake with a note. Use a delay, a local time, or a repeat rule for when it fires. A Wake is not a duty to speak, and you may stay silent when it arrives.',
    execute: async (request, options) => {
      if (options === undefined)
        throw new Error('wake_create requires a call id')
      if (request.check !== undefined && run === undefined)
        throw new Error('A check needs your Workspace, which is not running.')
      const data = createdWake(request, clock.now(), timeZone)
      await commit([
        {
          data,
          key: `wake-set:${options.callId}`,
          kind: 'wake',
        },
      ])
      await arm()
      if (data.repeat === undefined)
        return `Wake ${data.id} is set for ${formatTime.format(data.nextAt)}.`
      return `Cron ${data.id} repeats ${data.repeat}, next at ${formatTime.format(data.nextAt)}.`
    },
    inputSchema: wakeCreateInputSchema,
    name: 'wake_create',
  })

  const wakeList = tool({
    description: 'List pending Wakes and Crons, with their next firing time, repeat rule, note and check.',
    execute: async () => listWakeText(await pending()),
    inputSchema: z.strictObject({}),
    name: 'wake_list',
  })

  const wakeDelete = tool({
    description: 'Delete a pending Wake or Cron by its id. A Wake that already fired or was deleted cannot be deleted.',
    execute: async ({ id }) => {
      const state = (await states()).find(candidate => candidate.id === id)
      if (state === undefined)
        throw new Error(`No Wake has the id ${id}. Use an id from wake_list.`)
      if (state.phase === 'fired')
        throw new Error(`Wake ${id} already fired at ${formatTime.format(state.lastFiredAt)} and cannot be deleted.`)
      if (state.phase === 'cancelled')
        throw new Error(`Wake ${id} is already deleted.`)
      await commit([
        {
          data: { id, phase: 'cancelled' },
          kind: 'wake',
        },
      ])
      await arm()
      return `Wake ${id} is deleted.`
    },
    inputSchema: wakeDeleteInputSchema,
    name: 'wake_delete',
  })

  return {
    context: async () => `${WAKE_RULES}\n\n${pendingBlock(await pending())}`,
    name: 'ravu/wakes',
    setup: async (ravu) => {
      commit = ravu.commit
      await fire(true)
      await arm()
      return timer.clear
    },
    tools: () => [wakeCreate, wakeList, wakeDelete],
  }
}

const wakesModule: PluginModule = ({ keys, options, provide }) => {
  const { missed } = wakeOptionsSchema.parse(options ?? {})
  provide('@ravu/plugin-wakes', {
    build: ({ dependsOn }) => {
      const run = dependsOn.shell?.value.run
      return wakes({
        clock: dependsOn.clock,
        journal: dependsOn.journal,
        missed,
        ...(run !== undefined && { run }),
        timeZone: dependsOn.settings.timeZone,
      })
    },
    dependsOn: {
      clock: keys.clock,
      journal: keys.journal,
      settings: keys.settings,
      shell: optional(shellKey),
    },
  })
}

export default wakesModule
