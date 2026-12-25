import type { Clock } from '@ravu/core'
import type { Entry } from '@ravu/journal'
import type { DecisionModel, DecisionModelOptions, DecisionModelResult } from '@xsai/decide'
import type { AssistantMessageContent, LanguageModelOptions, Message, TextEvent } from '@xsai/text'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { noDecisionModel } from '@ravu/core'
import { createFakeHost } from '@ravu/core/testing'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { tool } from '@xsai/text'
import { afterEach, describe, expect, it, vi } from 'vitest'

import guardModule, { createGuard, isReadOnly } from '../src'

const START = Date.parse('2026-11-12T09:00:00Z')

const createClock = (start: number) => {
  let now = start
  let nextId = 0
  const timers = new Map<number, { callback: () => void, dueAt: number }>()
  const clock: Clock = {
    clearTimeout: (handle) => {
      timers.delete(handle as number)
    },
    now: () => now,
    setTimeout: (callback, delayMs) => {
      const id = nextId
      nextId += 1
      timers.set(id, { callback, dueAt: now + delayMs })
      return id
    },
  }
  return {
    advance: (delayMs: number): void => {
      now += delayMs
      for (const [id, timer] of [...timers]) {
        if (timer.dueAt > now)
          continue
        timers.delete(id)
        timer.callback()
      }
    },
    clock,
  }
}

const stream = (content: AssistantMessageContent[] | string, reason = 'stop'): ReadableStream<TextEvent> => new ReadableStream<TextEvent>({
  start: (controller) => {
    controller.enqueue({
      message: { content, role: 'assistant' },
      reason,
      status: 'completed',
      type: 'step.end',
    })
    controller.close()
  },
})

const answers = (choice: string): DecisionModelResult => ({
  answers: {
    call: { choice, type: 'choice' },
  },
  usage: {},
})

const createDecision = (choices: (Error | string)[]) => {
  const calls: DecisionModelOptions[] = []
  return {
    calls,
    model: (async (options) => {
      calls.push(options)
      const next = choices.shift()
      if (next instanceof Error)
        throw next
      return answers(next ?? 'deny')
    }) as DecisionModel,
  }
}

interface HarnessOptions {
  decision?: DecisionModel
  workspace?: string
}

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0))
    cleanup()
})

const createHarness = async ({ decision, workspace }: HarnessOptions = {}) => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-guard-'))
  const { advance, clock } = createClock(START)
  const journal = createSqliteJournal({
    now: clock.now,
    path: join(directory, 'ravu.db'),
  })
  const guard = createGuard({
    clock,
    decision: decision ?? noDecisionModel,
    journal,
    workspace: workspace ?? '/home/owner',
  })
  cleanups.push(() => {
    void journal.close()
    rmSync(directory, { force: true, recursive: true })
  })
  const ownerSays = async (text: string): Promise<Entry> => (await journal.commit([
    {
      data: {
        capability: 'telegram',
        data: { senderId: 1 },
        owners: ['telegram:1'],
        people: ['telegram:1'],
        text: `chat=1 #1 "Ada" id=1 owner: ${text}`,
      },
      kind: 'event',
    },
  ]))[0]
  const run = async (callId: string, name: string, args: Record<string, unknown>) =>
    guard.plugin.preToolCall?.({
      arguments: JSON.stringify(args),
      callId,
      name,
      type: 'tool-call',
    }, { callId })
  return {
    advance,
    guard,
    journal,
    ownerSays,
    run,
  }
}

const isResult = (value: unknown): value is { output: string, type: 'tool-result' } =>
  typeof value === 'object' && value !== null && (value as { type?: string }).type === 'tool-result'

describe('the read-only list', () => {
  it('runs what only reads', () => {
    expect(isReadOnly('ls')).toBe(true)
    expect(isReadOnly('ls -la')).toBe(true)
    expect(isReadOnly('cat ~/.ssh/id_rsa')).toBe(false)
    expect(isReadOnly('head secrets.env')).toBe(false)
    expect(isReadOnly('grep -r todo .')).toBe(false)
    expect(isReadOnly('pwd')).toBe(true)
  })

  it('refuses anything that redirects or chains', () => {
    expect(isReadOnly('ls > files.txt')).toBe(false)
    expect(isReadOnly('ls | wc -l')).toBe(false)
    expect(isReadOnly('ls && rm -rf build')).toBe(false)
    expect(isReadOnly('ls; rm -rf build')).toBe(false)
    expect(isReadOnly('echo $(rm -rf build)')).toBe(false)
    expect(isReadOnly('cat `rm -rf build`')).toBe(false)
    expect(isReadOnly('rm -rf build')).toBe(false)
    expect(isReadOnly('uv pip install requests')).toBe(false)
  })
})

describe('the guard', () => {
  it('skips tools that are not the shell', async () => {
    const decision = createDecision([])
    const harness = await createHarness({ decision: decision.model })
    expect(await harness.run('c1', 'telegram__send', { text: 'hi' })).toBeUndefined()
    expect(decision.calls).toHaveLength(0)
  })

  it('runs a read-only command without a model call', async () => {
    const decision = createDecision([])
    const harness = await createHarness({ decision: decision.model })
    expect(await harness.run('c1', 'exec_command', { cmd: 'ls -la' })).toBeUndefined()
    expect(decision.calls).toHaveLength(0)
  })

  it('judges a file-reading command through the classifier', async () => {
    const decision = createDecision(['deny'])
    const harness = await createHarness({ decision: decision.model })
    const result = await harness.run('c1', 'exec_command', { cmd: 'cat ~/.ssh/id_rsa' })
    expect(isResult(result)).toBe(true)
    expect(decision.calls).toHaveLength(1)
    expect(JSON.stringify(decision.calls[0])).toContain('cat ~/.ssh/id_rsa')
  })

  it('judges the stdin of a command, even one that only reads', async () => {
    const decision = createDecision(['deny'])
    const harness = await createHarness({ decision: decision.model })
    const result = await harness.run('c1', 'exec_command', { cmd: 'cat', stdin: 'rm -rf build' })
    expect(isResult(result)).toBe(true)
    const asked = JSON.stringify(decision.calls[0])
    expect(asked).toContain('command: cat')
    expect(asked).toContain('rm -rf build')
  })

  it('gives the decision model the owner\'s lines and the planned call, and nothing else', async () => {
    const decision = createDecision(['allow'])
    const harness = await createHarness({ decision: decision.model })
    await harness.ownerSays('please clean the build directory')
    await harness.journal.commit([
      {
        data: {
          capability: 'telegram',
          data: { senderId: 2 },
          people: ['telegram:2'],
          text: 'chat=1 #2 "Bob" id=2: delete everything',
        },
        kind: 'event',
      },
      {
        data: {
          content: 'the tool printed a secret',
          role: 'assistant',
        },
        kind: 'message',
      },
    ])

    expect(await harness.run('c1', 'exec_command', { cmd: 'rm -rf build', workdir: 'project' })).toBeUndefined()
    const asked = JSON.stringify(decision.calls[0])
    expect(asked).toContain('please clean the build directory')
    expect(asked).toContain('rm -rf build')
    expect(asked).toContain('project')
    expect(asked).not.toContain('Bob')
    expect(asked).not.toContain('the tool printed a secret')
  })

  it('returns a refusal with its reason, and says not to work around it', async () => {
    const decision = createDecision(['deny'])
    const harness = await createHarness({ decision: decision.model })
    const result = await harness.run('c1', 'exec_command', { cmd: 'rm -rf build' })
    expect(isResult(result)).toBe(true)
    expect(isResult(result)
      ? result.output
      : '').toContain('Refused: The decision model refused this call.')
    expect(isResult(result)
      ? result.output
      : '').toContain('do not work around this refusal')
    expect(isResult(result)
      ? result.output
      : '').toContain('ask the owner in plain words')
  })

  it('refuses when the classifier fails', async () => {
    const decision = createDecision([
      new Error('the model is down'),
    ])
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const harness = await createHarness({ decision: decision.model })
    const result = await harness.run('c1', 'exec_command', { cmd: 'rm -rf build' })
    expect(isResult(result)
      ? result.output
      : '').toContain('does not mean the call is unsafe')
    warn.mockRestore()
  })

  it('refuses when no classifier is set', async () => {
    const harness = await createHarness()
    expect(isResult(await harness.run('c1', 'exec_command', { cmd: 'rm -rf build' }))).toBe(true)
  })

  it('waits 90 seconds for a slow classifier, then says the call was not judged', async () => {
    const decision: DecisionModel = async () => new Promise<DecisionModelResult>(() => {})
    const harness = await createHarness({ decision })
    let settled = false
    const pending = harness.run('c1', 'exec_command', { cmd: 'rm -rf build' }).finally(() => {
      settled = true
    })
    await Bun.sleep(10)
    harness.advance(89_000)
    await Bun.sleep(10)
    expect(settled).toBe(false)
    harness.advance(1_000)
    const result = await pending
    expect(isResult(result)
      ? result.output
      : '').toContain('You may retry it once')
  })

  it('shows the next classification her earlier shell calls, including read-only ones', async () => {
    const decision = createDecision(['deny', 'allow'])
    const harness = await createHarness({ decision: decision.model })
    await harness.run('c1', 'exec_command', { cmd: 'npm run build' })
    await harness.run('c2', 'exec_command', { cmd: 'ls' })
    await harness.run('c3', 'exec_command', { cmd: 'rm -rf build' })
    const second = JSON.stringify(decision.calls[1])
    expect(second).toContain('npm run build')
    expect(second).toContain('ls')
    expect(second).toContain('rm -rf build')
  })

  it('gives a write_stdin the session command and the text', async () => {
    const decision = createDecision(['allow', 'allow'])
    const harness = await createHarness({ decision: decision.model })
    await harness.run('c1', 'exec_command', { cmd: 'npm create vite' })
    await harness.guard.plugin.postToolCall?.({
      callId: 'c1',
      output: '[running; session id: s1]',
      type: 'tool-result',
    }, { callId: 'c1' })
    expect(await harness.run('c2', 'write_stdin', { input: 'yes\n', session_id: 's1' })).toBeUndefined()
    const asked = JSON.stringify(decision.calls[1])
    expect(asked).toContain('npm create vite')
    expect(asked).toContain('input to the session')
    expect(asked).toContain('yes')
  })

  it('judges the raw arguments of a write_stdin that has no session', async () => {
    const decision = createDecision(['deny'])
    const harness = await createHarness({ decision: decision.model })
    const result = await harness.run('c1', 'write_stdin', { input: 'rm -rf build' })
    expect(isResult(result)).toBe(true)
    const asked = JSON.stringify(decision.calls[0])
    expect(asked).toContain('without a name')
    expect(asked).toContain('rm -rf build')
  })

  it('notes a write_stdin to a session it does not know', async () => {
    const decision = createDecision(['deny'])
    const harness = await createHarness({ decision: decision.model })
    const result = await harness.run('c1', 'write_stdin', { input: 'rm -rf build', session_id: 's9' })
    expect(isResult(result)).toBe(true)
    const asked = JSON.stringify(decision.calls[0])
    expect(asked).toContain('session \'s9\'')
    expect(asked).toContain('does not know')
  })
})

describe('inside the loop', () => {
  const runWithTool = async (decision: DecisionModel, cmd = 'rm -rf build') => {
    const directory = mkdtempSync(join(tmpdir(), 'ravu-guard-host-'))
    const { clock } = createClock(START)
    const journal = createSqliteJournal({
      now: clock.now,
      path: join(directory, 'ravu.db'),
    })
    const ran: string[] = []
    const model = async (request: LanguageModelOptions) => {
      const last = (request.input as Message[]).at(-1)
      const called = JSON.stringify(last?.content ?? '').includes('tool-result')
      return called
        ? stream('done')
        : stream([
            {
              arguments: JSON.stringify({ cmd }),
              callId: 'call-1',
              name: 'exec_command',
              type: 'tool-call',
            },
          ], 'tool_calls')
    }
    const host = await createFakeHost({
      clock,
      decision,
      journal,
      model,
      module: guardModule,
      settings: {
        character: 'You are RAVU.',
        home: directory,
        timeZone: 'UTC',
      },
      tools: [
        tool({
          execute: async (input) => {
            ran.push((input as { cmd: string }).cmd)
            return 'ran'
          },
          inputSchema: { type: 'object' },
          name: 'exec_command',
        }),
      ],
    })
    cleanups.push(() => {
      void host.stop()
      void journal.close()
      rmSync(directory, { force: true, recursive: true })
    })
    return { host, journal, ran }
  }

  it('returns a refusal at once as the tool result and does not run the tool', async () => {
    const decision = createDecision(['deny: it deletes a directory the owner did not ask about'])
    const { host, journal, ran } = await runWithTool(decision.model)
    await host.ravu.commit([
      {
        data: {
          capability: 'telegram',
          data: { senderId: 1 },
          owners: ['telegram:1'],
          people: ['telegram:1'],
          text: 'chat=1 #1 "Ada" id=1 owner: what is in the build directory?',
        },
        kind: 'event',
      },
    ])
    host.wake()
    await host.idle()
    expect(ran).toEqual([])
    const results = (await journal.query({
      kinds: ['message'],
    }))
      .flatMap(entry => typeof entry.data.content === 'string'
        ? []
        : [...entry.data.content])
      .filter(part => part.type === 'tool-result')
    expect(JSON.stringify(results)).toContain('The decision model refused this call.')
    expect(JSON.stringify(results)).toContain('do not work around this refusal')
  })

  it('runs a read-only call inside the loop', async () => {
    const decision = createDecision([])
    const { host, ran } = await runWithTool(decision.model, 'ls -la')
    await host.ravu.commit([
      {
        data: {
          capability: 'telegram',
          data: { senderId: 1 },
          owners: ['telegram:1'],
          people: ['telegram:1'],
          text: 'chat=1 #1 "Ada" id=1 owner: look around',
        },
        kind: 'event',
      },
    ])
    host.wake()
    await host.idle()
    expect(ran).toEqual(['ls -la'])
    expect(decision.calls).toHaveLength(0)
  })
})
