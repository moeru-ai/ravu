import type { Clock, PluginModule, RavuHost } from '@ravu/core'
import type { Entry, Journal } from '@ravu/journal'
import type { AssistantMessageContent, ExecutableTool, LanguageModel, LanguageModelOptions, TextEvent, ToolResultPart } from '@xsai/text'

import { createFakeHost } from '@ravu/core/testing'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import wakesModule, { wakes } from '../src'

type Reply = (() => Promise<AssistantMessageContent[] | string>) | AssistantMessageContent[] | string

const stream = (content: AssistantMessageContent[] | string): ReadableStream<TextEvent> => new ReadableStream<TextEvent>({
  start: (controller) => {
    controller.enqueue({
      message: { content, role: 'assistant' },
      reason: Array.isArray(content)
        ? 'tool-calls'
        : 'stop',
      status: 'completed',
      type: 'step.end',
    })
    controller.close()
  },
})

const call = (name: string, callId: string, args?: unknown): AssistantMessageContent[] => [
  {
    arguments: JSON.stringify(args ?? {}),
    callId,
    name,
    type: 'tool-call',
  },
]

const text = (value: unknown): string => JSON.stringify(value)

const createClock = (start: number) => {
  let now = start
  let nextId = 0
  const timers = new Map<number, { callback: () => void, dueAt: number }>()
  const log: number[] = []
  const clock: Clock = {
    clearTimeout: (handle) => {
      timers.delete(handle as number)
    },
    now: () => now,
    setTimeout: (callback, delayMs) => {
      const id = nextId
      nextId += 1
      log.push(delayMs)
      timers.set(id, { callback, dueAt: now + delayMs })
      return id
    },
  }
  return {
    advance: (delayMs: number): void => {
      const target = now + delayMs
      while (true) {
        const due = [
          ...timers.entries(),
        ]
          .filter(([, timer]) => timer.dueAt <= target)
          .toSorted((left, right) => left[1].dueAt - right[1].dueAt)
          .at(0)
        if (due === undefined)
          break
        timers.delete(due[0])
        now = due[1].dueAt
        due[1].callback()
      }
      now = target
    },
    clock,
    delays: () => log.map(String),
    setNow: (value: number): void => {
      now = value
    },
  }
}

const withShell = (run: (command: string) => string): PluginModule => (context) => {
  context.provide('@ravu/plugin-shell', {
    build: () => ({
      name: 'ravu/shell',
      run: async (command: string) => run(command),
      tools: () => [],
    }),
    dependsOn: {},
  })
  wakesModule(context)
}

describe('wakes', () => {
  const start = Date.UTC(2026, 9, 23, 9, 0)
  let clock: ReturnType<typeof createClock>
  let hosts: RavuHost[]
  let requests: { instructions?: string, messages: unknown }[]
  let script: Reply[]
  let journal: Journal

  const entries = async (): Promise<Entry[]> => journal.query()

  const toolResults = async (): Promise<ToolResultPart[]> => (await entries()).flatMap((entry) => {
    if (entry.kind !== 'message' || typeof entry.data.content === 'string')
      return []
    return (entry.data.content as readonly { type: string }[]).filter((part): part is ToolResultPart => part.type === 'tool-result')
  })

  const startHost = async ({ now = start, options, shell }: { now?: number, options?: unknown, shell?: (command: string) => string } = {}): Promise<RavuHost> => {
    clock.setNow(now)
    const model: LanguageModel = async (options: LanguageModelOptions) => {
      requests.push({
        instructions: typeof options.input === 'string'
          ? undefined
          : options.input.find(message => message.role === 'system')?.content as string | undefined,
        messages: structuredClone(options.input),
      })
      const next = script.shift()
      if (next === undefined)
        throw new Error('the model was called more often than the script expected')
      return stream(typeof next === 'function'
        ? await next()
        : next)
    }
    const agent = await createFakeHost({
      clock: clock.clock,
      decision: async () => {
        throw new Error('No decision model is configured.')
      },
      journal,
      model,
      module: shell === undefined
        ? wakesModule
        : withShell(shell),
      options,
      settings: {
        character: 'You are a test character.',
        home: '',
        timeZone: 'UTC',
      },
    })
    hosts.push(agent)
    return agent
  }

  const send = async (host: RavuHost, text: string): Promise<void> => {
    await host.ravu.commit([
      {
        data: { capability: 'test', text },
        kind: 'event',
      },
    ])
  }

  const kill = async (host: RavuHost): Promise<void> => {
    await host.stop()
    hosts = hosts.filter(candidate => candidate !== host)
  }

  const turnsEnded = async (count: number): Promise<void> => vi.waitFor(async () => {
    const ended = (await entries()).filter(entry => entry.kind === 'turn' && entry.data.phase === 'end')
    expect(ended.length).toBeGreaterThanOrEqual(count)
  }, { timeout: 30_000 })

  const wakeEntries = async () => (await entries()).filter(entry => entry.kind === 'wake')

  beforeEach(() => {
    clock = createClock(start)
    hosts = []
    requests = []
    script = []
    journal = createSqliteJournal({ path: ':memory:' })
  })

  afterEach(async () => {
    await Promise.all(hosts.map(async host => host.stop().catch(() => {})))
    await journal.close()
  })

  it('fires a one-shot Wake once, with its note and time, and lists it until it fires', async () => {
    script = [
      call('wake_create', 'set-1', { note: 'drink water', when: 'in 1 minute' }),
      'set',
      'done',
    ]
    const host = await startHost()

    await send(host, 'remind me')
    await turnsEnded(1)
    expect(clock.delays()).toEqual(['60000'])
    expect(text(requests[0].messages)).toContain('A Wake carries a note and is not a duty to speak.')

    clock.advance(60_000)
    await turnsEnded(2)

    expect(requests).toHaveLength(3)
    expect(text(requests[2].messages)).toContain('A Wake is due')
    expect(text(requests[2].messages)).toContain('drink water')
    expect(text(requests[2].messages)).toContain('Fri, 23 Oct 2026, 09:01')

    const wakes = await wakeEntries()
    const [wake, fired] = wakes
    const id = (wake.data as { id: string }).id
    expect(wakes.map(entry => entry.data.phase)).toEqual(['set', 'fired'])
    expect(text(requests[1].messages)).toContain('1 pending Wake or Cron')
    expect(text(requests[1].messages)).toContain(`${id} at Fri, 23 Oct 2026, 09:01: drink water`)
    expect(text(requests[1].messages)).not.toContain('\n- w-')

    const notice = (await entries()).find(entry => entry.kind === 'event' && (entry.key?.startsWith('wake-notice:') ?? false))
    expect(notice).toMatchObject({
      causedBy: [fired.id],
      data: {
        occurredAt: start + 60_000,
      },
      key: `wake-notice:${id}:${start + 60_000}`,
    })
    expect(text(notice?.data)).toContain('A Wake is due')
    expect(text(notice?.data)).toContain('drink water')

    clock.advance(0)
    await Bun.sleep(300)
    expect(requests).toHaveLength(3)
    expect((await entries()).filter(entry => entry.kind === 'event' && (entry.key?.startsWith('wake-notice:') ?? false))).toHaveLength(1)
  })

  it('deletes a Wake, keeps it deleted, and refuses a second deletion', async () => {
    script = [
      call('wake_create', 'set-1', { note: 'drink water', when: 'in 10 minutes' }),
      'set',
    ]
    const host = await startHost()
    await send(host, 'remind me')
    await turnsEnded(1)

    const id = ((await wakeEntries())[0].data as { id: string }).id
    script = [
      call('wake_delete', 'delete-1', { id }),
      'deleted',
      call('wake_delete', 'delete-2', { id }),
      'already deleted',
      call('wake_delete', 'delete-3', { id: 'w-missing' }),
      'no such Wake',
    ]

    await send(host, 'delete it')
    await turnsEnded(2)
    expect(text(requests[3].messages)).toContain('No pending Wakes or Crons.')
    await send(host, 'delete it again')
    await turnsEnded(3)
    await send(host, 'delete a missing one')
    await turnsEnded(4)

    expect((await wakeEntries()).map(entry => entry.data.phase)).toEqual(['set', 'cancelled'])
    expect((await toolResults()).at(-1)?.output).toContain('No Wake has the id w-missing.')

    clock.advance(600_000)
    await Bun.sleep(300)
    expect(requests).toHaveLength(8)
    expect((await entries()).filter(entry => entry.kind === 'event' && (entry.key?.startsWith('wake-notice:') ?? false))).toHaveLength(0)
  })

  it('reads local times and delay forms, and moves a past or too-soon time to one minute away', async () => {
    script = [
      [
        ...call('wake_create', 'set-1', { note: 'later', when: '2026-10-23 09:30' }),
        ...call('wake_create', 'set-2', { note: 'past', when: '2026-10-23 08:59' }),
        ...call('wake_create', 'set-3', { note: 'soon', when: 'in 30s' }),
        ...call('wake_create', 'set-4', { note: 'iso', when: 'PT1H30M' }),
        ...call('wake_create', 'set-5', { note: 'compact', when: '2h30m' }),
      ],
      'set',
    ]
    const host = await startHost()

    await send(host, 'remind me five times')
    await turnsEnded(1)

    const nextAt = (await wakeEntries()).map(entry => (entry.data as { nextAt: number }).nextAt)
    expect(nextAt).toEqual([
      start + 30 * 60_000,
      start + 60_000,
      start + 60_000,
      start + 90 * 60_000,
      start + 150 * 60_000,
    ])
  })

  it('caps the timer for a Wake too far away for one timeout', async () => {
    script = [
      call('wake_create', 'set-1', { note: 'renew it', when: 'in 30 days' }),
      'set',
    ]
    const host = await startHost()
    await send(host, 'remind me')
    await turnsEnded(1)

    expect(clock.delays()).toEqual(['2147483647'])
  })

  it('does not create a second Wake when the same call is retried', async () => {
    script = [
      [
        ...call('wake_create', 'set-1', { note: 'drink water', when: 'in 10 minutes' }),
        ...call('wake_create', 'set-1', { note: 'drink water', when: 'in 10 minutes' }),
      ],
      'set',
    ]
    const host = await startHost()

    await send(host, 'remind me')
    await turnsEnded(1)

    expect((await wakeEntries()).filter(entry => entry.data.phase === 'set')).toHaveLength(1)
  })

  it('refuses wake_create without a call id, so a retry cannot set a second Wake', async () => {
    const plugin = wakes({
      clock: clock.clock,
      journal,
      timeZone: 'UTC',
    })
    await plugin.setup?.({
      commit: async entries => journal.commit(entries),
      journal,
      on: () => () => {},
    })
    const [setWake] = (plugin.tools?.() ?? []) as ExecutableTool[]

    await expect(async () => setWake.execute({ note: 'drink water', when: 'in 10 minutes' })).rejects.toThrow('call id')
    expect(await wakeEntries()).toHaveLength(0)
  })

  it('validates the shared missed-run option', async () => {
    await expect(startHost({
      options: { missed: 'later' },
    })).rejects.toThrow()
  })

  it('repeats a Cron at its local time, keeping its id and note', async () => {
    script = [
      call('wake_create', 'set-1', { note: 'check the inbox', when: 'weekdays 09:00' }),
      'set',
      'done',
      'done',
    ]
    const host = await startHost()

    await send(host, 'every weekday at nine')
    await turnsEnded(1)

    clock.advance(3 * 86_400_000)
    await turnsEnded(2)
    clock.advance(86_400_000)
    await turnsEnded(3)

    const wakes = await wakeEntries()
    const id = (wakes[0].data as { id: string }).id
    expect(wakes.map(entry => entry.data.phase)).toEqual([
      'set',
      'fired',
      'set',
      'fired',
      'set',
    ])
    expect(new Set(wakes.map(entry => (entry.data as { id: string }).id))).toEqual(new Set([id]))
    expect(text(requests[2].messages)).toContain('It repeats weekdays 09:00.')
    expect(text(requests[2].messages)).toContain('It has not fired before.')
    expect(text(requests[2].messages)).toContain('check the inbox')
    expect(text(requests[2].messages)).toContain('Mon, 26 Oct 2026, 09:00')
    expect(text(requests[3].messages)).toContain('It last fired at Mon, 26 Oct 2026, 09:00.')
    expect(text(requests[3].messages)).toContain('Tue, 27 Oct 2026, 09:00')
  })

  it('deletes and recreates a Cron to change its note', async () => {
    script = [
      call('wake_create', 'set-1', { note: 'check the inbox', when: 'daily 09:00' }),
      'set',
    ]
    const host = await startHost()
    await send(host, 'every morning at nine')
    await turnsEnded(1)

    const id = ((await wakeEntries())[0].data as { id: string }).id
    script = [
      call('wake_delete', 'delete-1', { id }),
      'deleted',
    ]
    await send(host, 'change the note')
    await turnsEnded(2)

    script = [
      call('wake_create', 'set-2', { note: 'check the post', when: 'daily 09:00' }),
      'created',
    ]
    await send(host, 'create it again')
    await turnsEnded(3)

    expect((await wakeEntries()).map(entry => entry.data.phase)).toEqual(['set', 'cancelled', 'set'])
    expect(text(requests[5].messages)).toContain('1 pending Wake or Cron')
    expect(text(requests[5].messages)).toContain('check the post')
  })

  it('deletes a Cron, and it never fires again', async () => {
    script = [
      call('wake_create', 'set-1', { note: 'check the inbox', when: 'daily 09:00' }),
      'set',
    ]
    const host = await startHost()
    await send(host, 'every morning at nine')
    await turnsEnded(1)

    const id = ((await wakeEntries())[0].data as { id: string }).id
    script = [
      call('wake_delete', 'delete-1', { id }),
      'cancelled',
    ]
    await send(host, 'forget it')
    await turnsEnded(2)

    expect((await wakeEntries()).map(entry => entry.data.phase)).toEqual(['set', 'cancelled'])
    expect(text(requests[3].messages)).toContain('No pending Wakes or Crons.')

    clock.advance(7 * 24 * 3_600_000)
    await Bun.sleep(300)
    expect(requests).toHaveLength(4)
  })

  it('fires once for the latest run missed under once, and says how many it missed', async () => {
    script = [
      call('wake_create', 'set-1', { note: 'check the inbox', when: 'daily 09:00' }),
      'set',
    ]
    const host = await startHost()
    await send(host, 'every morning at nine')
    await turnsEnded(1)
    await kill(host)

    script = [
      'handled',
    ]
    await startHost({ now: start + 4 * 86_400_000 + 3_600_000 })
    await turnsEnded(2)

    expect(text(requests[2].messages)).toContain('came due while ravu was down')
    expect(text(requests[2].messages)).toContain('Tue, 27 Oct 2026, 09:00')
    expect(text(requests[2].messages)).toContain('Missed 3 runs while off.')
    expect((await wakeEntries()).filter(entry => entry.data.phase === 'fired')).toHaveLength(1)

    script = ['handled again']
    clock.advance(24 * 3_600_000)
    await turnsEnded(3)
    const [last] = (await entries()).filter(entry => entry.kind === 'event' && (entry.key?.startsWith('wake-notice:') ?? false)).toReversed()
    expect(text(last.data)).not.toContain('missed')
  })

  it('waits for the next run under skip and says how many it missed on her next turn', async () => {
    script = [
      call('wake_create', 'set-1', { note: 'check the inbox', when: 'daily 09:00' }),
      'set',
    ]
    const host = await startHost({
      options: { missed: 'skip' },
    })
    await send(host, 'every morning at nine, skipping what it misses')
    await turnsEnded(1)
    await kill(host)

    script = [
      'hello',
    ]
    const restarted = await startHost({
      now: start + 4 * 86_400_000 + 3_600_000,
      options: { missed: 'skip' },
    })
    await send(restarted, 'are you there')
    await turnsEnded(2)

    expect(text(requests[2].messages)).toContain('missed 4 runs while off')
    expect((await wakeEntries()).filter(entry => entry.data.phase === 'fired')).toHaveLength(0)
    expect((await wakeEntries()).at(-1)?.data).toMatchObject({ nextAt: start + 5 * 86_400_000 })
  })

  it('lists active Wakes and Crons but not deleted ones', async () => {
    const plugin = wakes({
      clock: clock.clock,
      journal,
      run: async () => 'clean',
      timeZone: 'UTC',
    })
    await plugin.setup?.({
      commit: async entries => journal.commit(entries),
      journal,
      on: () => () => {},
    })
    const [create, list, remove] = (plugin.tools?.() ?? []) as ExecutableTool[]
    await create.execute({ note: 'drink water', when: 'in 20 minutes' }, { callId: 'create-1' })
    await create.execute({ check: 'git status --short', note: 'check the inbox', when: 'daily 09:00' }, { callId: 'create-2' })
    const listed = String(await list.execute({}))
    expect(listed).toContain('drink water')
    expect(listed).toContain('repeats daily 09:00')
    expect(listed).toContain('check: git status --short')
    const id = ((await wakeEntries())[0].data as { id: string }).id
    await remove.execute({ id })
    expect(String(await list.execute({}))).not.toContain('drink water')
    expect(String(await list.execute({}))).toContain('check the inbox')
  })

  it('refuses to delete a Wake after it has fired', async () => {
    const plugin = wakes({ clock: clock.clock, journal, timeZone: 'UTC' })
    await plugin.setup?.({
      commit: async entries => journal.commit(entries),
      journal,
      on: () => () => {},
    })
    const [create, , remove] = (plugin.tools?.() ?? []) as ExecutableTool[]
    await create.execute({ note: 'drink water', when: 'in 1 minute' }, { callId: 'create-1' })
    const id = ((await wakeEntries())[0].data as { id: string }).id
    clock.advance(60_000)
    await vi.waitFor(async () => expect((await wakeEntries()).map(entry => entry.data.phase)).toContain('fired'))
    await expect(remove.execute({ id })).rejects.toThrow('already fired')
  })

  it('refuses unknown when values with the accepted forms', async () => {
    const plugin = wakes({ clock: clock.clock, journal, timeZone: 'UTC' })
    await plugin.setup?.({
      commit: async entries => journal.commit(entries),
      journal,
      on: () => () => {},
    })
    const [create] = (plugin.tools?.() ?? []) as ExecutableTool[]
    await expect(create.execute({ note: 'tomorrow', when: 'tomorrow morning' }, { callId: 'create-1' })).rejects.toThrow('delay such as')
    expect(await wakeEntries()).toHaveLength(0)
  })

  it('does not count a Cron run with unchanged output as a due Wake', async () => {
    const plugin = wakes({
      clock: clock.clock,
      journal,
      run: async () => 'clean',
      timeZone: 'UTC',
    })
    await plugin.setup?.({
      commit: async entries => journal.commit(entries),
      journal,
      on: () => () => {},
    })
    const [setWake] = (plugin.tools?.() ?? []) as ExecutableTool[]

    await setWake.execute({ check: 'git status --short', note: 'watch the tree', when: 'every 2h' }, { callId: 'set-1' })
    await setWake.execute({ note: 'drink water', when: 'every 2h' }, { callId: 'set-2' })
    clock.advance(2 * 3_600_000)
    await vi.waitFor(async () => expect((await wakeEntries()).filter(entry => entry.data.phase === 'fired')).toHaveLength(2), { timeout: 30_000 })

    const notices = (await entries()).filter((entry): entry is Entry<'event'> => entry.kind === 'event' && (entry.key?.startsWith('wake-notice:') ?? false))
    expect(notices).toHaveLength(1)
    expect(notices[0].data.text).toContain('A Wake is due:')
    expect(notices[0].causedBy).toHaveLength(1)
  })

  it('wakes her only when a Cron\'s check output changes, and then shows both outputs', async () => {
    const outputs = [
      'clean',
      'clean',
      'dirty',
    ]
    const commands: string[] = []
    const plugin = wakes({
      clock: clock.clock,
      journal,
      run: async (command) => {
        commands.push(command)
        return outputs.shift() ?? 'clean'
      },
      timeZone: 'UTC',
    })
    await plugin.setup?.({
      commit: async entries => journal.commit(entries),
      journal,
      on: () => () => {},
    })
    const [setWake] = (plugin.tools?.() ?? []) as ExecutableTool[]

    await setWake.execute({ check: 'git status --short', note: 'watch the tree', when: 'every 2h' }, { callId: 'set-1' })
    clock.advance(2 * 3_600_000)
    await vi.waitFor(async () => expect((await wakeEntries()).filter(entry => entry.data.phase === 'fired')).toHaveLength(1), { timeout: 30_000 })

    const notices = async () => (await entries()).filter((entry): entry is Entry<'event'> => entry.kind === 'event' && (entry.key?.startsWith('wake-notice:') ?? false))
    expect(await notices()).toHaveLength(0)
    expect(commands).toEqual(['git status --short'])

    clock.advance(2 * 3_600_000)
    await vi.waitFor(async () => expect((await wakeEntries()).filter(entry => entry.data.phase === 'fired')).toHaveLength(2), { timeout: 30_000 })

    expect(await notices()).toHaveLength(0)

    clock.advance(2 * 3_600_000)
    await vi.waitFor(async () => expect(await notices()).toHaveLength(1), { timeout: 30_000 })

    const [notice] = await notices()
    expect(notice.data.text).toContain('It repeats every 2h.')
    expect(notice.data.text).toContain('Check output: dirty\n  Previous output: clean')
    expect(commands).toEqual([
      'git status --short',
      'git status --short',
      'git status --short',
    ])
  })

  it('runs a Cron\'s check through her shell plugin', async () => {
    const commands: string[] = []
    script = [
      call('wake_create', 'set-1', {
        check: 'git status --short',
        note: 'watch the tree',
        when: 'every 2h',
      }),
      'set',
    ]
    const host = await startHost({
      shell: (command) => {
        commands.push(command)
        return 'clean'
      },
    })

    await send(host, 'watch the tree')
    await turnsEnded(1)
    expect(JSON.stringify(await toolResults())).not.toContain('Workspace')
    clock.advance(2 * 3_600_000)
    await vi.waitFor(() => expect(commands).toEqual(['git status --short']), { timeout: 30_000 })
  })

  it('keeps a pending Wake across a restart and fires it at the same time', async () => {
    script = [
      call('wake_create', 'set-1', { note: 'drink water', when: 'in 10 minutes' }),
      'set',
    ]
    const host = await startHost()
    await send(host, 'remind me')
    await turnsEnded(1)
    await kill(host)

    script = [
      'done',
    ]
    await startHost()
    expect(clock.delays().at(-1)).toBe('600000')

    clock.advance(600_000)
    await turnsEnded(2)

    expect(requests).toHaveLength(3)
    expect(text(requests[2].messages)).toContain('drink water')
    expect(text(requests[2].messages)).toContain('Fri, 23 Oct 2026, 09:10')
    expect((await wakeEntries()).map(entry => entry.data.phase)).toEqual(['set', 'fired'])
  })

  it('delivers a Wake missed while down once, with its original time, labelled missed', async () => {
    script = [
      call('wake_create', 'set-1', { note: 'drink water', when: 'in 10 minutes' }),
      'set',
    ]
    const host = await startHost()
    await send(host, 'remind me')
    await turnsEnded(1)
    await kill(host)

    script = [
      'handled',
    ]
    const restarted = await startHost({ now: start + 10 * 60_000 })
    await turnsEnded(2)

    expect(requests).toHaveLength(3)
    expect(text(requests[2].messages)).toContain('came due while ravu was down')
    expect(text(requests[2].messages)).toContain('Fri, 23 Oct 2026, 09:10')
    expect(text(requests[2].messages)).toContain('drink water')
    expect((await wakeEntries()).map(entry => entry.data.phase)).toEqual(['set', 'fired'])
    expect((await entries()).filter(entry => entry.kind === 'event' && (entry.key?.startsWith('wake-notice:') ?? false))).toHaveLength(1)

    await kill(restarted)
    await startHost({ now: start + 20 * 60_000 })
    await Bun.sleep(300)
    expect(requests).toHaveLength(3)
    expect((await entries()).filter(entry => entry.kind === 'event' && (entry.key?.startsWith('wake-notice:') ?? false))).toHaveLength(1)
  })

  it('puts Wakes that come due together into one notice and one turn', async () => {
    script = [
      [
        ...call('wake_create', 'set-1', { note: 'drink water', when: 'in 1 minute' }),
        ...call('wake_create', 'set-2', { note: 'stretch', when: 'in 1 minute' }),
      ],
      'set',
      'done',
    ]
    const host = await startHost()
    await send(host, 'remind me twice')
    await turnsEnded(1)

    clock.advance(60_000)
    await turnsEnded(2)

    const event = (await entries()).filter(entry => entry.kind === 'event' && (entry.key?.startsWith('wake-notice:') ?? false))
    expect(event).toHaveLength(1)
    expect(text(event[0].data)).toContain('drink water')
    expect(text(event[0].data)).toContain('stretch')
    expect((await wakeEntries()).filter(entry => entry.data.phase === 'fired')).toHaveLength(2)
    expect(requests).toHaveLength(3)
  })

  it('brings a Wake due during a turn into the next step without aborting the turn', async () => {
    script = [
      call('wake_create', 'set-1', { note: 'drink water', when: 'in 1 minute' }),
      'set',
    ]
    const host = await startHost()
    await send(host, 'remind me')
    await turnsEnded(1)

    const release = Promise.withResolvers<AssistantMessageContent[] | string>()
    script = [
      async () => release.promise,
      'noted',
    ]
    await send(host, 'think')
    await vi.waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(3), { timeout: 30_000 })

    clock.advance(60_000)
    await vi.waitFor(async () => expect((await entries()).filter(entry => entry.kind === 'event' && (entry.key?.startsWith('wake-notice:') ?? false))).toHaveLength(1), { timeout: 30_000 })
    release.resolve(call('wake_create', 'set-2', { note: 'stretch', when: 'in 10 minutes' }))
    await vi.waitFor(() => expect(requests.length).toBeGreaterThanOrEqual(4), { timeout: 30_000 })
    await turnsEnded(2)

    expect(text(requests[3].messages)).toContain('A Wake is due')
    expect(text(requests[3].messages)).toContain('drink water')
    const statuses = (await entries()).flatMap(entry => entry.kind === 'turn' && entry.data.phase === 'end'
      ? [entry.data.status]
      : [])
    expect(statuses).not.toContain('aborted')
    expect(requests).toHaveLength(4)
  })
})
