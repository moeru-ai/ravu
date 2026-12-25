import type { HostHarness, Reply } from './fixtures/host-harness'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { describe, expect, it, vi } from 'vitest'

import { useHost } from './fixtures/host-harness'

import '../src'

const text = (value: unknown): string => JSON.stringify(value)

const turnsEnded = async (h: HostHarness, count: number): Promise<void> => vi.waitFor(async () => {
  const ended = (await h.entries()).filter(entry => entry.kind === 'turn' && entry.data.phase === 'end')
  expect(ended.length).toBeGreaterThanOrEqual(count)
}, { timeout: 10_000 })

const expectEachRequestExtendsTheLast = (h: HostHarness, from = 0): void => {
  for (const [index, request] of h.requests.entries()) {
    if (index <= from)
      continue
    const before = h.requests[index - 1]
    expect(request.tools).toEqual(before.tools)
    expect(request.input.slice(0, before.input.length)).toEqual(before.input)
  }
}

describe.concurrent('the host process', () => {
  it('shows a message that arrives mid-task to a later step, without changing earlier context', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const release = Promise.withResolvers<Reply>()
    h.script = [
      async () => release.promise,
      {
        calls: [
          ['say', 'say-1'],
        ],
      },
      { text: 'done' },
    ]
    const host = await h.startHost()

    await h.send(host, 'first')
    await h.waitForRequests(1)
    await h.send(host, 'second')
    await vi.waitFor(async () => expect((await h.entries()).filter(entry => entry.kind === 'event')).toHaveLength(2), { timeout: 10_000 })
    release.resolve({
      calls: [
        ['act', 'act-1'],
      ],
    })
    await turnsEnded(h, 1)

    expect(text(h.requests[0].input)).not.toContain('second')
    const types = h.requests[1].input.map(item => item.type)
    expect(types.slice(h.requests[0].input.length)).toEqual(['function_call', 'function_call_output', 'message'])
    expect(text(h.requests[1].input.at(-1))).toContain('second')
    expectEachRequestExtendsTheLast(h)
  })

  it('has the tool call stored before the tool runs, and never runs it again after a kill', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['hang', 'hang-1'],
        ],
      },
    ]
    const host = await h.startHost()

    await h.send(host, 'go')
    await vi.waitFor(() => expect(h.marks()).toEqual(['hang']), { timeout: 10_000 })
    expect(text((await h.entries()).find(entry => entry.kind === 'message' && entry.data.role === 'assistant'))).toContain('hang-1')
    await h.kill(host)

    h.script = [
      {
        calls: [
          ['say', 'say-1'],
        ],
      },
      { text: 'done' },
    ]
    await h.startHost()
    await h.waitForRequests(3)

    expect((await h.toolResults())[0]).toMatchObject({ callId: 'hang-1', isError: true })
    expect(text(h.requests[1].input.at(-1))).toContain('The result is unknown')
    expect(h.marks()).toEqual(['hang', 'say'])
    expectEachRequestExtendsTheLast(h)
  })

  it('keeps the result of a parallel call that finished before the kill', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['act', 'act-1'],
          ['hang', 'hang-1'],
        ],
      },
    ]
    const host = await h.startHost()

    await h.send(host, 'go')
    await vi.waitFor(async () => {
      expect(await h.toolResults()).toHaveLength(1)
      expect(h.marks()).toContain('hang')
    }, { timeout: 10_000 })
    await h.kill(host)

    h.script = [
      {
        calls: [
          ['say', 'say-1'],
        ],
      },
      { text: 'done' },
    ]
    await h.startHost()
    await h.waitForRequests(3)

    const results = await h.toolResults()
    expect(results.find(result => result.callId === 'act-1')).toMatchObject({ output: 'acted' })
    expect(results.find(result => result.callId === 'hang-1')?.output).toContain('The result is unknown')
    expect(h.marks().filter(mark => mark === 'act')).toHaveLength(1)
  })

  it('finishes the work of a turn killed during a model call, showing the message once', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const never = Promise.withResolvers<Reply>()
    h.script = [
      async () => never.promise,
    ]
    const host = await h.startHost()

    await h.send(host, 'are you there')
    await h.waitForRequests(1)
    await h.kill(host)

    h.script = [
      {
        calls: [
          ['say', 'say-1'],
        ],
      },
      { text: 'done' },
    ]
    await h.startHost()
    await h.waitForRequests(3)

    expect(h.requests[1].input).toEqual(h.requests[0].input)
    expect(text(h.requests[1].input).match(/are you there/g)).toHaveLength(1)
    const turns = (await h.entries()).filter(entry => entry.kind === 'turn' && entry.data.phase === 'end')
    expect(turns[0].data).toMatchObject({ status: 'interrupted' })
    never.resolve({ text: 'too late' })
  })

  it('delivers input that was committed but not yet taken in when the process is killed', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const never = Promise.withResolvers<Reply>()
    h.script = [
      async () => never.promise,
    ]
    const host = await h.startHost()

    await h.send(host, 'first')
    await h.waitForRequests(1)
    await h.send(host, 'second')
    await vi.waitFor(async () => expect((await h.entries()).filter(entry => entry.kind === 'event')).toHaveLength(2), { timeout: 10_000 })
    await h.kill(host)

    h.script = [
      {
        calls: [
          ['say', 'say-1'],
        ],
      },
      { text: 'done' },
    ]
    await h.startHost()
    await h.waitForRequests(3)

    expect(text(h.requests[1].input)).toContain('second')
    never.resolve({ text: 'too late' })
  })

  it('delivers an event again if no step had taken it in before the process stopped', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    const journal = createSqliteJournal({
      path: h.db(),
    })
    await journal.commit([
      {
        data: {
          text: 'left waiting',
        },
        kind: 'event',
      },
    ])
    await journal.close()

    h.script = [
      {
        calls: [
          ['say', 'say-1'],
        ],
      },
      { text: 'done' },
    ]
    await h.startHost()
    await h.waitForRequests(2)

    expect(text(h.requests[0].input)).toContain('left waiting')
  })

  it('does not start a turn on restart when the last one finished', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['say', 'say-1'],
        ],
      },
      { text: 'done' },
    ]
    const host = await h.startHost()
    await h.send(host, 'hello')
    await turnsEnded(h, 1)
    await h.kill(host)

    await h.startHost()
    await Bun.sleep(300)

    expect(h.requests).toHaveLength(2)
  })

  it('stops at the step limit and shows her that on the next turn', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['act', 'act-1'],
        ],
      },
      {
        calls: [
          ['act', 'act-2'],
        ],
      },
    ]
    const host = await h.startHost({ HOST_MAX_STEPS: '2' })

    await h.send(host, 'go')
    await turnsEnded(h, 1)
    await Bun.sleep(200)
    expect(h.requests).toHaveLength(2)
    expect((await h.entries()).findLast(entry => entry.kind === 'turn')?.data).toMatchObject({ status: 'stopped' })

    h.script = [
      {
        calls: [
          ['say', 'say-1'],
        ],
      },
      { text: 'done' },
    ]
    await h.send(host, 'what happened')
    await h.waitForRequests(3)

    expect(text(h.requests[2].input)).toContain('step limit')
    expect(text(h.requests[2].input.at(-1))).toContain('what happened')
    expectEachRequestExtendsTheLast(h)
  })

  it('reminds her when the same call repeats, without starting a turn', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      ...Array.from({ length: 8 }, (_, index) => ({
        calls: [
          [
            'act',
            `act-${index}`,
          ] as [string, string],
        ],
      })),
      { text: 'done' },
    ]
    const host = await h.startHost()

    await h.send(host, 'go')
    await h.waitForRequests(9)
    await turnsEnded(h, 1)

    const outputs = (await h.toolResults()).map(result => result.output)
    expect(outputs).toHaveLength(8)
    expect(outputs.filter(output => typeof output === 'string' && output.includes('Reminder'))).toHaveLength(3)
    expect(outputs[2]).toContain('3 times')
    expect(outputs[4]).toContain('5 times')
    expect(outputs[7]).toContain('8 times')
    expect(h.requests).toHaveLength(9)
  })

  it('sends a tool image back inside its function call output, and keeps answering', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['see', 'see-1'],
        ],
      },
      { text: 'a calm sea' },
      { text: 'still here' },
    ]
    const host = await h.startHost()

    await h.send(host, 'look outside')
    await turnsEnded(h, 1)
    await h.send(host, 'what next')
    await turnsEnded(h, 2)

    expect(h.requests[1].input.find(item => item.type === 'function_call_output' && item.call_id === 'see-1')?.output).toContainEqual({
      image_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
      type: 'input_image',
    })
    expect(text(h.requests[2].input)).toContain('input_image')
    expect((await h.entries()).findLast(entry => entry.kind === 'turn')?.data).toMatchObject({ status: 'done' })
    expectEachRequestExtendsTheLast(h)
  })

  it('keeps a message after a failed model call, and shows it on the next turn', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      { failure: 400 },
    ]
    const host = await h.startHost()

    await h.send(host, 'first')
    await turnsEnded(h, 1)
    expect((await h.entries()).findLast(entry => entry.kind === 'turn')?.data).toMatchObject({ status: 'failed' })

    h.script = [
      {
        calls: [
          ['say', 'say-1'],
        ],
      },
      { text: 'done' },
    ]
    await h.send(host, 'second')
    await h.waitForRequests(2)

    expect(text(h.requests[1].input)).toContain('first')
    expect(text(h.requests[1].input)).toContain('second')
  })

  it('wakes on a doubling backoff until the cap', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = Array.from({ length: 8 }, () => ({ text: '' }))
    const host = await h.startHost({ HOST_CLOCK: 'manual', HOST_TRANSIENT: '8' })

    await h.send(host, 'first')
    await vi.waitFor(() => expect(h.clockLog()).toEqual(['60000']), { timeout: 10_000 })

    for (const delay of [
      '120000',
      '240000',
      '480000',
      '960000',
      '1800000',
    ]) {
      await h.send(host, '!tick')
      await vi.waitFor(() => expect(h.clockLog().at(-1)).toBe(delay), { timeout: 10_000 })
    }

    await h.send(host, '!tick')
    await vi.waitFor(() => expect(h.clockLog()).toHaveLength(7), { timeout: 10_000 })
    expect(h.clockLog().at(-1)).toBe('1800000')
    expect(h.requests).toHaveLength(7)
  })

  it('resets the backoff after a successful turn', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      { text: '' },
      { text: '' },
    ]
    const host = await h.startHost({ HOST_CLOCK: 'manual', HOST_TRANSIENT: '1' })

    await h.send(host, 'first')
    await vi.waitFor(() => expect(h.clockLog()).toEqual(['60000']), { timeout: 10_000 })
    await h.send(host, '!tick')
    await turnsEnded(h, 2)
    expect(h.clockLog()).toEqual(['60000'])

    h.script.push({ text: '' })
    await h.send(host, '!transient 1')
    await h.send(host, 'second')
    await vi.waitFor(() => expect(h.clockLog()).toEqual(['60000', '60000']), { timeout: 10_000 })
  })

  it('cancels a pending wake on stop', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      { text: '' },
    ]
    const host = await h.startHost({ HOST_CLOCK: 'manual', HOST_TRANSIENT: '1' })

    await h.send(host, 'first')
    await vi.waitFor(() => expect(h.clockLog()).toEqual(['60000']), { timeout: 10_000 })
    await h.send(host, '!stop')
    await host.exited

    expect(h.clockLog()).toContain('cleared')
  })

  it('does not wake for any other failure', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      { failure: 400 },
    ]
    const host = await h.startHost({ HOST_CLOCK: 'manual' })

    await h.send(host, 'first')
    await turnsEnded(h, 1)
    await Bun.sleep(300)

    expect(h.requests).toHaveLength(1)
    expect(h.clockLog()).toEqual([])
  })

  it('does not wake when the model fails for good', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      { failure: 401 },
    ]
    const host = await h.startHost({ HOST_CLOCK: 'manual', HOST_RESILIENCE: '1' })

    await h.send(host, 'first')
    await turnsEnded(h, 1)
    await vi.waitFor(() => expect(h.diagnostics.join('')).toContain('[ravu] the turn failed'), { timeout: 10_000 })
    await Bun.sleep(300)

    expect(h.requests).toHaveLength(1)
    expect(h.clockLog()).toEqual([])
  })

  it('wakes once after a failed last turn at restart', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      { failure: 400 },
    ]
    const host = await h.startHost({ HOST_CLOCK: 'manual' })

    await h.send(host, 'first')
    await turnsEnded(h, 1)
    await h.kill(host)

    h.script = [
      { text: '' },
    ]
    await h.startHost({ HOST_CLOCK: 'manual' })
    await h.waitForRequests(2)

    expect(h.requests).toHaveLength(2)
  })

  it('wakes once after an aborted last turn at restart', async ({ onTestFinished }) => {
    const h = useHost(onTestFinished)
    h.script = [
      {
        calls: [
          ['hang', 'hang-1'],
        ],
      },
    ]
    const host = await h.startHost({ HOST_CLOCK: 'manual' })

    await h.send(host, 'go')
    await vi.waitFor(() => expect(h.marks()).toEqual(['hang']), { timeout: 10_000 })
    await h.send(host, '!abort')
    await vi.waitFor(async () => {
      const aborted = (await h.entries()).find(entry => entry.kind === 'turn' && entry.data.phase === 'end' && entry.data.status === 'aborted')
      expect(aborted).toBeDefined()
    }, { timeout: 10_000 })
    await h.send(host, '!stop')
    await host.exited

    h.script = [
      { text: '' },
    ]
    await h.startHost({ HOST_CLOCK: 'manual' })
    await h.waitForRequests(2)

    expect(h.requests).toHaveLength(2)
  })
})
