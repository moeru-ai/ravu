import type { Entry } from '@ravu/journal'

import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { call, say, scripted, stream, toolCall } from '@ravu/core/testing'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { readConfigFile } from '@ravu/ravu/internal'
import { afterEach, describe, expect, it } from 'vitest'

import { writeScenario, writeSimHome } from '../test/helpers'
import { runSim } from './run'
import { timelineOf } from './timeline'

const HOUR = 3_600_000
const START = Date.UTC(2026, 10, 23, 8, 0)

const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0))
    rmSync(home, { force: true, recursive: true })
})

const entriesOf = async (run: { directory: string }): Promise<Entry[]> => {
  const journal = createSqliteJournal({
    path: join(run.directory, 'data', 'ravu.db'),
    readonly: true,
  })
  try {
    return await journal.query()
  }
  finally {
    await journal.close()
  }
}

describe('a run', () => {
  it('passes two virtual days in seconds, and sleep ends at the time the plugin set', async () => {
    const { dir, home } = writeSimHome(['sleep'])
    homes.push(dir)
    const scenarioPath = writeScenario(dir, [
      'start = "2026-11-23T08:00"',
      'days = 2',
      '',
      '[owner]',
      'name = "RAVU"',
      'persona = "A programmer who is tired in the evening."',
      '',
      '[[owner.away]]',
      'from = "09:00"',
      'to = "18:00"',
      '',
    ].join('\n'))
    const her = scripted(call('sleep'), say('Good night.'))

    const run = await runSim({
      home,
      maxSteps: 10,
      models: { her: her.model },
      out: join(dir, 'run'),
      scenarioPath,
      without: [],
    })

    expect(run.steps).toBe(2)
    expect(run.ownerCalls).toBe(0)
    expect(run.ownerMessages).toBe(0)
    expect(run.herMessages).toBe(0)
    expect(run.awayMessages).toBe(0)
    expect(run.realMs).toBeLessThan(5000)

    const entries = await entriesOf(run)
    const tired = entries.find(entry => entry.kind === 'event' && entry.data.capability === 'ravu/sleep')
    const tiredAt = START + 0.99 * 16 * HOUR
    expect(Math.abs((tired?.at ?? 0) - tiredAt)).toBeLessThan(2000)

    const sleep = entries.find(entry => entry.kind === 'sleep' && entry.data.phase === 'start')
    const until = sleep?.kind === 'sleep' && sleep.data.phase === 'start'
      ? sleep.data.until
      : 0
    expect(Math.abs((until ?? 0) - (tiredAt + 0.99 * 8 * HOUR))).toBeLessThan(2000)
    const awake = entries.find(entry => entry.kind === 'sleep' && entry.data.phase === 'end')
    expect(Math.abs((awake?.at ?? 0) - (tiredAt + 0.99 * 8 * HOUR))).toBeLessThan(2000)

    const built = readFileSync(run.timeline, 'utf8')
    expect(built).toContain('Her model steps: 2')
    expect(built).toContain('Messages: 0 from the owner, 0 from her')
    expect(built).toContain('turn: an event from ravu/sleep')
    expect(built).toContain('awake (time)')
    expect(timelineOf(entries, 'UTC')).toBe(built)

    expect(existsSync(join(run.directory, 'data', 'ravu.db'))).toBe(true)
    expect(existsSync(join(run.directory, 'workspace'))).toBe(true)
    expect(readConfigFile(join(run.directory, 'config', 'config.toml')).workspace).toBe(join(run.directory, 'workspace'))
    expect(existsSync(join(dir, 'ravu.db'))).toBe(false)
  })

  it('does not jump time while a turn runs', async () => {
    const { dir, home } = writeSimHome([])
    homes.push(dir)
    const scenarioPath = writeScenario(dir, [
      'start = "2026-11-23T08:00"',
      'days = 0.02',
      '',
      '[owner]',
      'name = "RAVU"',
      'persona = "A programmer who is tired in the evening."',
      '',
      '[[messages]]',
      'at = "2026-11-23T08:02"',
      'text = "Still there?"',
      '',
    ].join('\n'))
    const her = scripted(
      async (options) => {
        await Bun.sleep(1500)
        return say('Hello.')(options)
      },
      say('All done.'),
      say('Yes.'),
    )

    const run = await runSim({
      home,
      maxSteps: 10,
      models: { her: her.model },
      out: join(dir, 'run'),
      scenarioPath,
      without: [],
    })

    const entries = await entriesOf(run)
    expect(entries.filter(entry => entry.kind === 'event').map(entry => entry.data.text)).toContain('Still there?')
    const turn = entries.find(entry => entry.kind === 'turn' && entry.data.phase === 'start')
    const step = entries.find(entry => entry.kind === 'step')
    expect(step!.at - turn!.at).toBeGreaterThanOrEqual(1500)
    expect(step!.at - turn!.at).toBeLessThan(10_000)
  })

  it('does not jump time while the owner writes', async () => {
    const { dir, home } = writeSimHome([])
    homes.push(dir)
    const scenarioPath = writeScenario(dir, [
      'start = "2026-11-23T08:00"',
      'days = 0.1',
      '',
      '[owner]',
      'name = "RAVU"',
      'persona = "A programmer who is bored on a weekend."',
      '',
      '[[messages]]',
      'at = "2026-11-23T08:02"',
      'text = "Talk to me?"',
      '',
    ].join('\n'))
    const her = scripted(
      () => stream({
        content: [
          toolCall('simchat__send', 'send-1', JSON.stringify({ text: 'Sure.' })),
        ],
        role: 'assistant',
      }, 'tool_calls'),
      say(''),
      say(''),
    )
    const owner = scripted(async (options) => {
      await Bun.sleep(1500)
      return say('Tell me something fun.')(options)
    })

    const run = await runSim({
      home,
      maxSteps: 10,
      models: { her: her.model, owner: owner.model },
      out: join(dir, 'run'),
      scenarioPath,
      without: [],
    })

    const entries = await entriesOf(run)
    expect(entries.filter(entry => entry.kind === 'event').map(entry => entry.data.text)).toContain('Tell me something fun.')
  })

  it('fails at start on a plugin name it does not know', async () => {
    const { dir, home } = writeSimHome(['sleep'])
    homes.push(dir)
    const scenarioPath = writeScenario(dir, [
      'start = "2026-11-23T08:00"',
      'days = 1',
      '',
      '[owner]',
      'name = "RAVU"',
      'persona = "A programmer."',
      '',
    ].join('\n'))
    await expect(runSim({
      home,
      maxSteps: 10,
      out: join(dir, 'run'),
      scenarioPath,
      without: ['nope'],
    })).rejects.toThrow('There is no plugin \'nope\'.')
  })
})
