import type { Clock, Plugin, Ravu } from '@ravu/core'
import type { Journal } from '@ravu/journal'
import type { SqliteMemory } from '@ravu/plugin-memory-baseline'
import type { WikiPaths } from '@ravu/plugin-memory-baseline-wiki'
import type {} from '@ravu/plugin-sleep'
import type { LanguageModel, Tool } from '@xsai/text'

import type { DreamFiles } from './files'
import type { TranscriptPart } from './transcript'

import { errorMessageFrom } from '@moeru/std/error'
import { commitPaths, createTimer } from '@ravu/core'
import { searchMemoryTool } from '@ravu/plugin-memory'
import { generateText, maxSteps } from '@xsai/text'

import { createFiles } from './files'
import { ANALYZER_PROMPT, ORGANIZER_PROMPT, ORGANIZER_WITHOUT_WIKI_PROMPT } from './prompt'
import { renderTranscript, splitTranscript } from './transcript'

declare module '@ravu/journal' {
  interface EntryMap {
    dream: DreamData
  }
}

export type DreamData
  = | { after: number, phase: 'start' }
    | { changed: string[], failure?: string, phase: 'end', through: number }

export interface DreamOptions {
  clock: Clock
  deepAfter: number
  journal: Pick<Journal, 'query'>
  memory: Pick<SqliteMemory, 'search'>
  model: LanguageModel
  timeZone: string
  wiki?: WikiPaths
  workspace: string
}

const ANALYZER_STEPS = 20
const ORGANIZER_STEPS = 30

export const createDream = ({ clock, deepAfter, journal, memory, model, timeZone, wiki, workspace }: DreamOptions): Plugin => {
  let commit: Ravu['commit']
  let through = 0
  const timer = createTimer(clock)
  let turnRunning = false
  let pending = false
  let running = false
  let stopped = false
  let abort: AbortController | undefined
  let chain = Promise.resolve()
  let start: () => void

  const armDeepSleep = (sleepStartedAt: number): void => {
    timer.arm(sleepStartedAt + deepAfter, () => {
      if (turnRunning) {
        pending = true
        return
      }
      start()
    })
  }

  const record = async (failure: string | undefined, done: number, changed: readonly string[]): Promise<void> => {
    await commit([
      {
        data: {
          changed: [...changed],
          ...(failure === undefined
            ? {}
            : { failure }),
          phase: 'end',
          through: done,
        },
        kind: 'dream',
      },
    ])
  }

  const scope = wiki === undefined
    ? 'Your scope is MEMORY.md alone; wiki/ is not in your scope.'
    : 'Your scope is MEMORY.md and wiki/.'

  const analyze = async (parts: readonly TranscriptPart[], files: DreamFiles, search: Tool, signal: AbortSignal): Promise<{ done: number, failure?: string }> => {
    let done = through
    for (const part of parts) {
      try {
        await generateText(model, {
          input: [
            { content: ANALYZER_PROMPT, role: 'system' },
            { content: `${scope}\n\n${part.text}`, role: 'user' },
          ],
          signal,
          stopWhen: maxSteps(ANALYZER_STEPS),
          tools: [...files.tools, search],
        })
      }
      catch (error) {
        return { done, failure: `The analyzer failed: ${errorMessageFrom(error)}` }
      }
      if (files.refused())
        return { done, failure: 'A write was refused because a file changed since the dream read it.' }
      done = part.through
    }
    return { done }
  }

  const organize = async (files: DreamFiles, signal: AbortSignal): Promise<string | undefined> => {
    try {
      await generateText(model, {
        input: [
          {
            content: wiki === undefined
              ? ORGANIZER_WITHOUT_WIKI_PROMPT
              : ORGANIZER_PROMPT,
            role: 'system',
          },
          { content: 'Organize the notes.', role: 'user' },
        ],
        signal,
        stopWhen: maxSteps(ORGANIZER_STEPS),
        tools: files.tools,
      })
    }
    catch (error) {
      return `The organizer failed: ${errorMessageFrom(error)}`
    }
    if (files.refused())
      return 'A write was refused because a file changed since the dream read it.'
    return undefined
  }

  const dream = async (): Promise<void> => {
    if (stopped)
      return
    const entries = await journal.query({
      afterSeq: through,
      kinds: ['message'],
    })
    const lines = renderTranscript(entries, timeZone)
    if (lines.length === 0) {
      if (entries.length > 0) {
        through = entries.at(-1)!.seq
        await record(undefined, through, [])
      }
      return
    }
    const parts = splitTranscript(lines)
    if (parts.length === 0)
      return

    const files = await createFiles({
      knownSeqs: lines.map(line => line.seq),
      verifySeq: async seq => (await journal.query({
        afterSeq: seq - 1,
        beforeSeq: seq + 1,
        limit: 1,
      })).length > 0,
      workspace,
      ...(wiki === undefined
        ? {}
        : { wiki: wiki.directory }),
    })
    const search = searchMemoryTool({ journal, memory, timeZone })
    const controller = new AbortController()
    abort = controller
    try {
      await commit([
        {
          data: { after: through, phase: 'start' },
          kind: 'dream',
        },
      ])

      const { done, failure: analyzed } = await analyze(parts, files, search, controller.signal)
      if (stopped)
        return
      let failure = analyzed
      if (failure === undefined)
        failure = await organize(files, controller.signal)
      if (stopped)
        return

      try {
        const date = Temporal.Instant.fromEpochMilliseconds(clock.now()).toZonedDateTimeISO(timeZone).toPlainDate().toString()
        commitPaths(workspace, files.changed(), `Dream ${date}`)
      }
      catch (error) {
        failure ??= `The commit failed: ${errorMessageFrom(error)}`
      }
      through = done
      await record(failure, done, files.changed())
    }
    finally {
      abort = undefined
    }
  }

  start = (): void => {
    if (running || stopped)
      return
    pending = false
    running = true
    chain = chain.then(async () => {
      try {
        await dream()
      }
      catch (error) {
        console.warn('[ravu/memory-baseline-dreaming] a dream failed:', errorMessageFrom(error))
      }
      finally {
        running = false
      }
    })
  }

  return {
    name: 'ravu/memory-baseline-dreaming',
    setup: async (ravu) => {
      commit = ravu.commit
      const dreams = await journal.query({
        kinds: ['dream'],
      })
      const last = dreams.filter(entry => entry.data.phase === 'end').at(-1)
      through = last !== undefined && last.data.phase === 'end'
        ? last.data.through
        : 0
      const [lastTurn] = await journal.query({
        kinds: ['turn'],
        limit: 1,
        order: 'desc',
      })
      turnRunning = lastTurn?.data.phase === 'start'
      const [lastSleep] = await journal.query({
        kinds: ['sleep'],
        limit: 1,
        order: 'desc',
      })
      if (lastSleep?.data.phase === 'start' && !dreams.some(entry => entry.at >= lastSleep.at))
        armDeepSleep(lastSleep.at)
      ravu.on('sleep', (entry) => {
        if (entry.data.phase === 'start')
          armDeepSleep(entry.at)
        else
          timer.clear()
      })
      ravu.on('turn', (entry) => {
        if (entry.data.phase === 'start') {
          turnRunning = true
          return
        }
        turnRunning = false
        if (pending)
          start()
      })
      return async () => {
        stopped = true
        timer.clear()
        abort?.abort()
        await chain
      }
    },
  }
}
