import type { Entry, EntryKind } from '@ravu/journal'
import type { Message, TextEvent, Tool } from '@xsai/text'

import type { Compactor } from './compaction'
import type { ContextItem } from './context'
import type { CreateLoopOptions, Loop, Plugin, Ravu, StreamEventKind, TurnEndDetail } from './types'

import { errorMessageFrom } from '@moeru/std/error'
import { tryCatchAsync } from '@moeru/std/try-catch'
import { maxSteps } from '@xsai/text'

import { systemClock } from '../host/clock'
import { createEventFormat } from '../journal/entries'
import { createAdmission } from './admission'
import { createCompaction } from './compaction'
import { boundaryItems, cardMessage, isErased, isResultMessage, messagesOf } from './context'
import { applyErase } from './erase'
import { idleTool } from './idle'
import { answerLostCalls } from './lost-calls'
import { syncPluginContext } from './plugin-context'
import { buildTools } from './plugin-tools'
import { repeatReminder } from './repeat-reminder'
import { largeResults, redact } from './result-plugins'
import { runTurn } from './run-turn'
import { estimateTokens } from './tokens'
import { wakeBackoff } from './wake-backoff'

const RUNTIME = 'ravu/loop'
const CARD_RECITAL_TOKENS = 12_000

type Kind = EntryKind | StreamEventKind
type LoopState = 'new' | 'running' | 'starting' | 'stopped' | 'stopping' | 'turning'

interface Registration {
  handler: (value: unknown) => unknown
  plugin: string
}

export const createLoop = ({
  attachments,
  clock = undefined,
  contextWindow = undefined,
  instructions,
  journal,
  model,
  plugins: pluginOptions = [],
  secrets = [],
  stopWhen = maxSteps(10),
  timeZone = 'UTC',
  tools = [],
}: CreateLoopOptions): Loop => {
  const core = [
    redact(secrets),
    largeResults(),
    repeatReminder(),
    idleTool(),
  ]
  const plugins = [
    ...core,
    ...pluginOptions.toSorted((left, right) => left.name.localeCompare(right.name)),
  ]
  const cleanups = new Map<Plugin, () => unknown>()
  const handlers = new Map<Kind, Registration[]>()
  const idleWaiters: (() => void)[] = []
  const pending: { entry: Entry<'event'>, message: Message }[] = []
  const formatEvent = createEventFormat(timeZone)
  const context: ContextItem[] = []
  let tokensSinceCard = 0
  let controller: AbortController | undefined
  let compaction: Compactor | undefined
  let notify: (() => void) | undefined
  let previous: Entry<'event'> | undefined
  let state: LoopState = 'new'
  let woken = false

  const getTools = (): Tool[] => buildTools(tools, plugins)

  const orderOf = (name: string): number => name === RUNTIME
    ? -1
    : plugins.findIndex(plugin => plugin.name === name)

  const dispatch = async (kind: Kind, value: unknown): Promise<void> => {
    const registrations = handlers.get(kind)
    if (registrations === undefined)
      return
    const ordered = registrations.toSorted((left, right) => orderOf(left.plugin) - orderOf(right.plugin))
    for (const registration of ordered) {
      const { error } = await tryCatchAsync(async () => registration.handler(value))
      if (error != null)
        console.warn(`[ravu] the plugin '${registration.plugin}' failed to handle '${kind}':`, errorMessageFrom(error))
    }
  }

  const rebuildContext = async (): Promise<void> => {
    const [lastCompaction] = await journal.query({
      kinds: ['compaction'],
      limit: 1,
      order: 'desc',
    })
    const messages = await journal.query({
      afterSeq: lastCompaction == null
        ? 0
        : lastCompaction.data.firstKeptSeq - 1,
      kinds: ['message'],
    })
    const items = messages.map((entry): ContextItem => ({
      message: entry.data,
      seq: entry.seq,
    }))
    const rebuilt = lastCompaction == null
      ? items.filter(item => !isErased(item.message))
      : boundaryItems({
          boundary: lastCompaction.seq,
          card: instructions,
          messages: items,
          summary: lastCompaction.data.summary,
        })
    context.splice(0, context.length, ...rebuilt)
    tokensSinceCard = lastCompaction == null
      ? estimateTokens(messagesOf(rebuilt))
      : 0
  }

  const commit: Ravu['commit'] = async (entries) => {
    const stored = await journal.commit(entries)
    for (const entry of stored)
      await dispatch(entry.kind, entry)
    for (const entry of stored) {
      if (entry.kind !== 'erase')
        continue
      const erased = await applyErase({
        attachments,
        compaction,
        journal,
        rebuildContext,
      }, entry)
      const kept = pending.filter(({ entry }) => !erased.has(entry.id))
      pending.splice(0, pending.length, ...kept)
    }
    return stored
  }

  if (contextWindow !== undefined) {
    compaction = createCompaction({
      attachments,
      commit,
      context,
      instructions,
      journal,
      model,
      tools: getTools,
      window: contextWindow,
    })
  }

  const publish = async (event: TextEvent): Promise<void> => {
    if (event.type === 'raw')
      return
    await dispatch(event.type, event)
  }

  const on = (plugin: string, kind: Kind, handler: (value: unknown) => unknown): (() => void) => {
    const registration: Registration = {
      handler,
      plugin,
    }
    const list = handlers.get(kind) ?? []
    list.push(registration)
    handlers.set(kind, list)
    return () => {
      const current = handlers.get(kind)
      const index = current?.indexOf(registration) ?? -1
      if (index !== -1)
        current?.splice(index, 1)
    }
  }

  const removeHandlers = (name?: string): void => {
    for (const [kind, registrations] of handlers) {
      const kept = registrations.filter(registration => registration.plugin === RUNTIME
        || (name !== undefined && registration.plugin !== name))
      if (kept.length === 0)
        handlers.delete(kind)
      else
        handlers.set(kind, kept)
    }
  }

  const ravuFor = (plugin: string): Ravu => ({
    commit,
    journal,
    on: (kind, handler) => on(plugin, kind, handler as (value: unknown) => unknown),
  })

  const ravu = ravuFor(RUNTIME)

  const wake = (): void => {
    if (state === 'stopped' || state === 'stopping')
      return
    woken = true
    notify?.()
  }

  const backoff = wakeBackoff({
    clock,
    wake,
  })
  const admission = createAdmission({
    clock: clock ?? systemClock,
    isStopped: () => state === 'stopped' || state === 'stopping',
    pending,
    wake: () => {
      if (state === 'turning')
        return
      wake()
    },
  })

  const queueEvent = (entry: Entry<'event'>): void => {
    pending.push({
      entry,
      message: formatEvent(entry, previous),
    })
    previous = entry
  }

  const flushPending = async (): Promise<void> => {
    if (pending.length === 0)
      return
    const queued = [...pending]
    await commit([
      ...answerLostCalls(messagesOf(context)).map(data => ({
        data,
        kind: 'message' as const,
      })),
      ...queued.map(({ entry, message }) => ({
        causedBy: [entry.id],
        data: message,
        kind: 'message' as const,
      })),
    ])
    pending.splice(0, queued.length)
  }

  const add = async (...messages: Message[]): Promise<void> => {
    await commit(messages.map(message => ({
      data: message,
      kind: 'message' as const,
    })))
  }

  const runOneTurn = async (): Promise<TurnEndDetail> => {
    controller = new AbortController()
    let detail: TurnEndDetail
    try {
      backoff.turnStarted()
      await commit([
        {
          data: { phase: 'start' },
          kind: 'turn',
        },
      ])
      detail = await runTurn({
        add,
        attachments,
        beforeEachStep: flushPending,
        commit,
        compact: async (force) => {
          const compacted = await compaction?.compact(force)
          if (compacted === true)
            tokensSinceCard = 0
        },
        context,
        controller,
        getTools,
        instructions,
        model,
        plugins,
        publish,
        stopWhen,
        syncContext: async () => {
          await syncPluginContext({
            add,
            context,
            plugins,
          })
          if (instructions !== undefined && instructions !== '' && tokensSinceCard >= CARD_RECITAL_TOKENS && !isResultMessage(context.at(-1)!.message)) {
            await add(cardMessage(instructions))
            tokensSinceCard = 0
          }
        },
      })
    }
    catch (error) {
      detail = {
        error,
        status: 'failed',
      }
    }
    controller = undefined
    try {
      await commit([
        {
          data: {
            error: errorMessageFrom(detail.error),
            phase: 'end',
            status: detail.status,
          },
          kind: 'turn',
        },
      ])
      if (detail.status === 'stopped') {
        await commit([
          ...answerLostCalls(messagesOf(context)).map(data => ({
            data,
            kind: 'message' as const,
          })),
          {
            data: { content: 'You reached the step limit for one turn, and your work stopped there.', role: 'user' },
            kind: 'message',
          },
        ])
      }
    }
    catch (error) {
      detail = {
        error,
        status: 'failed',
      }
    }
    backoff.turnEnded(detail)
    return detail
  }

  const pump = async (): Promise<void> => {
    while (state !== 'stopped') {
      await new Promise<void>((resolve) => {
        if (woken) {
          resolve()
          return
        }
        notify = resolve
      })
      notify = undefined
      if (state !== 'running')
        continue
      state = 'turning'
      let lastDetail: TurnEndDetail | undefined
      while (woken) {
        woken = false
        lastDetail = await runOneTurn()
      }
      state = state === 'turning'
        ? 'running'
        : 'stopped'
      if (state === 'running' && lastDetail?.status !== 'failed')
        admission.schedule()
      if (!woken) {
        for (const resolve of idleWaiters.splice(0))
          resolve()
      }
    }
  }

  const idle = async (): Promise<void> => {
    const working = state === 'turning' || state === 'stopping' || (state === 'running' && woken)
    if (!working)
      return
    await new Promise<void>(resolve => idleWaiters.push(resolve))
  }

  const setupPlugin = async (plugin: Plugin): Promise<void> => {
    const cleanup = await plugin.setup?.(ravuFor(plugin.name))
    if (cleanup != null)
      cleanups.set(plugin, cleanup)
  }

  const cleanup = async (plugin: Plugin): Promise<void> => {
    removeHandlers(plugin.name)
    const run = cleanups.get(plugin)
    if (cleanups.delete(plugin) && run !== undefined)
      await run()
  }

  const runCleanups = async (): Promise<unknown[]> => {
    const errors: unknown[] = []
    for (const plugin of [
      ...cleanups.keys(),
    ].reverse()) {
      try {
        await cleanup(plugin)
      }
      catch (error) {
        errors.push(error)
      }
    }
    return errors
  }

  const start = async (): Promise<void> => {
    if (state !== 'new')
      throw new Error('The loop already started.')
    state = 'starting'

    try {
      removeHandlers()
      await rebuildContext()

      const [lastDelivery] = await journal.query({
        hasCause: true,
        kinds: ['message'],
        limit: 1,
        order: 'desc',
      })
      previous = lastDelivery == null
        ? undefined
        : (await journal.query<'event'>({ ids: lastDelivery.causedBy }))[0]
      const waiting = await journal.query({
        afterSeq: previous?.seq ?? 0,
        kinds: ['event'],
      })
      const storedDefers = await journal.query({
        kinds: ['defer'],
      })
      admission.load(storedDefers.map(entry => entry.data))
      for (const entry of waiting) {
        if (entry.data.text !== '')
          queueEvent(entry)
      }

      for (const plugin of plugins)
        await setupPlugin(plugin)

      const [lastTurn] = await journal.query({
        kinds: ['turn'],
        limit: 1,
        order: 'desc',
      })
      const interrupted = lastTurn?.data.phase === 'start'
      if (interrupted) {
        await commit([
          {
            data: { phase: 'end', status: 'interrupted' },
            kind: 'turn',
          },
        ])
      }
      const unfinished = lastTurn?.data.phase === 'end' && (lastTurn.data.status === 'failed' || lastTurn.data.status === 'aborted')
      if (interrupted || unfinished)
        woken = true
    }
    catch (error) {
      state = 'new'
      await runCleanups()
      removeHandlers()
      throw error
    }

    state = 'running'
    admission.schedule()
    void pump()
  }

  const stop = async (): Promise<void> => {
    state = state === 'turning'
      ? 'stopping'
      : 'stopped'
    woken = false
    admission.stop()
    controller?.abort(new Error('The loop stopped.'))
    backoff.stop()
    notify?.()
    await idle()
    const errors: unknown[] = []
    const flushed = await tryCatchAsync(flushPending)
    if (flushed.error != null)
      errors.push(flushed.error)
    errors.push(...await runCleanups())
    if (errors.length === 1)
      throw errors[0]
    if (errors.length > 1)
      throw new AggregateError(errors, 'The loop could not stop cleanly.')
  }

  const addPlugin = async (plugin: Plugin): Promise<void> => {
    if (plugins.includes(plugin))
      throw new Error(`The plugin '${plugin.name}' is already in use.`)
    const users = [
      ...plugins.slice(core.length),
      plugin,
    ].toSorted((left, right) => left.name.localeCompare(right.name))
    plugins.splice(core.length, plugins.length - core.length, ...users)
    if (state === 'new' || state === 'starting')
      return
    try {
      await setupPlugin(plugin)
    }
    catch (error) {
      plugins.splice(plugins.indexOf(plugin), 1)
      removeHandlers(plugin.name)
      throw error
    }
  }

  const removePlugin = async (plugin: Plugin): Promise<void> => {
    const index = plugins.indexOf(plugin)
    if (index !== -1)
      plugins.splice(index, 1)
    await cleanup(plugin)
  }

  const abort = (reason?: unknown): void => {
    controller?.abort(reason)
  }

  on(RUNTIME, 'defer', (entry) => {
    admission.defer((entry as Entry<'defer'>).data)
  })
  on(RUNTIME, 'event', (entry) => {
    queueEvent(entry as Entry<'event'>)
    admission.schedule()
  })
  on(RUNTIME, 'step', (entry) => {
    const { usage } = (entry as Entry<'step'>).data
    if (usage !== undefined)
      compaction?.observe(usage)
  })
  on(RUNTIME, 'message', (entry) => {
    const stored = entry as Entry<'message'>
    context.push({
      message: stored.data,
      seq: stored.seq,
    })
    tokensSinceCard += estimateTokens([stored.data])
  })

  return {
    abort,
    addPlugin,
    idle,
    ravu,
    removePlugin,
    start,
    stop,
    wake,
  }
}
