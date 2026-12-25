import type { RavuHost } from '@ravu/core'
import type { Journal } from '@ravu/journal'
import type { ConfigFile, RavuHome } from '@ravu/ravu/internal'
import type { LanguageModel } from '@xsai/text'

import process from 'node:process'

import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { allPlugins, buildHer, loadConfig, writeConfigFile } from '@ravu/ravu/internal'

import { startSimChat } from './chat'
import { createSimClock } from './clock'
import { findLocalLibrary, offsetFileOf, withFaketime, writeOffset } from './faketime'
import { createOwnerModel } from './owner'
import { readScenario } from './scenario'
import { summarizeTimeline, summaryEntry } from './timeline'

const QUIET_MS = 1000
const TICK_MS = 100
const CONFIG_ENTRIES = [
  '.agents',
  'agent-browser.json',
  'characters',
  'codex-auth.json',
  'config.toml',
  'secrets.env',
]
const PLUGIN_ENTRIES = ['dist', 'node_modules', 'package.json']

export type SimEndReason = 'end' | 'signal' | 'steps'

export interface SimModels {
  her?: LanguageModel
  owner?: LanguageModel
}

export interface SimRun {
  awayMessages: number
  directory: string
  ended: SimEndReason
  herMessages: number
  ownerCalls: number
  ownerMessages: number
  realMs: number
  steps: number
  timeline: string
}

export interface SimRunOptions {
  home: RavuHome
  maxSteps: number
  models?: SimModels
  out?: string
  scenarioPath: string
  signal?: AbortSignal
  without: readonly string[]
  write?: (text: string) => void
}

const prepareRunDirectory = (home: RavuHome, out: string | undefined): { directory: string, home: RavuHome, workspace: string } => {
  const directory = out ?? mkdtempSync(join(tmpdir(), 'ravusim-'))
  const runHome: RavuHome = {
    config: join(directory, 'config'),
    data: join(directory, 'data'),
    fromEnv: true,
  }
  mkdirSync(runHome.config, { recursive: true })
  mkdirSync(runHome.data, { recursive: true })
  for (const entry of CONFIG_ENTRIES) {
    if (existsSync(join(home.config, entry)))
      cpSync(join(home.config, entry), join(runHome.config, entry), { recursive: true })
  }
  for (const entry of PLUGIN_ENTRIES) {
    if (existsSync(join(home.data, 'plugins', entry)))
      cpSync(join(home.data, 'plugins', entry), join(runHome.data, 'plugins', entry), { recursive: true })
  }
  const workspace = join(directory, 'workspace')
  mkdirSync(workspace, { recursive: true })
  writeConfigFile(join(runHome.config, 'config.toml'), { workspace })
  return { directory, home: runHome, workspace }
}

const waitForEnd = async ({ clock, end, host, maxSteps, quiet, signal, skipped, steps }: {
  clock: ReturnType<typeof createSimClock>
  end: number
  host: RavuHost
  maxSteps: number
  quiet: () => boolean
  signal?: AbortSignal
  skipped: () => void
  steps: () => number
}): Promise<SimEndReason> => {
  while (true) {
    if (signal?.aborted === true)
      return 'signal'
    if (clock.now() >= end)
      return 'end'
    if (steps() >= maxSteps)
      return 'steps'
    await Bun.sleep(TICK_MS)
    await host.idle()
    if (quiet() && clock.skip(end) !== undefined)
      skipped()
  }
}

export const runSim = async ({ home, maxSteps, models, out, scenarioPath, signal, without, write = () => {} }: SimRunOptions): Promise<SimRun> => {
  const run = prepareRunDirectory(home, out)
  const loaded = loadConfig(run.home)
  const { config, secrets } = loaded
  const scenario = readScenario(scenarioPath, config.timeZone)
  const clock = createSimClock(scenario.start)
  const offsetFile = offsetFileOf(run.home.data)
  writeOffset(offsetFile, clock)
  const localLibrary = findLocalLibrary()
  const journal = createSqliteJournal({
    now: clock.now,
    path: join(run.home.data, 'ravu.db'),
  })
  const started = Date.now()
  let lastCommit = started
  let steps = 0
  const watched: Journal = {
    close: journal.close,
    commit: async (entries) => {
      const stored = await journal.commit(entries)
      lastCommit = Date.now()
      steps += entries.filter(entry => entry.kind === 'step').length
      return stored
    },
    erase: journal.erase,
    query: journal.query,
  }

  const known = new Set(allPlugins(run.home).map(plugin => plugin.name))
  for (const name of without) {
    if (!known.has(name))
      throw new Error(`There is no plugin '${name}'.`)
  }
  const configured: ConfigFile = {
    ...config,
    plugins: withFaketime({
      ...config.plugins,
      ...Object.fromEntries(without.map(name => [name, false])),
    }, offsetFile, localLibrary),
  }
  const fallback = config.model
  if (fallback === undefined)
    throw new Error('No model is set. Run `ravu setup`.')

  const { persona } = scenario.owner
  const group = scenario.group
  const otherModel = persona === undefined && group === undefined
    ? undefined
    : models?.owner ?? createOwnerModel({
      environment: loaded.environment,
      fallback,
      home: run.home,
      reference: scenario.owner.model,
      secrets,
    })
  const chat = startSimChat({
    away: scenario.away,
    clock,
    ...(group !== undefined && otherModel !== undefined && {
      group: {
        ...group,
        model: otherModel,
      },
    }),
    messages: scenario.messages,
    name: scenario.owner.name,
    ...(persona !== undefined && otherModel !== undefined && {
      owner: {
        model: otherModel,
        persona,
      },
    }),
    timeZone: config.timeZone,
  })
  try {
    write(`Run directory: ${run.directory}\n`)
    const shell = config.plugins.shell
    const backend = typeof shell === 'object' && shell.backend !== undefined
      ? shell.backend
      : 'local'
    if (shell !== false && backend === 'local' && localLibrary === undefined)
      write('No libfaketime.so.1 was found, so her shell reads the real time.\n')
    const built = await buildHer({
      clock,
      config: configured,
      environment: loaded.environment,
      home: run.home,
      journal: watched,
      mcpServers: {
        simchat: {
          subscriptions: [
            { delivery: 'push', name: 'message' },
          ],
          url: chat.url,
        },
      },
      model: models?.her,
      program: {
        args: [],
        command: process.execPath,
      },
      secrets,
    })
    let ended: SimEndReason
    try {
      await built.host.start()
      ended = await waitForEnd({
        clock,
        end: scenario.end,
        host: built.host,
        maxSteps,
        quiet: () => !chat.busy() && Date.now() - lastCommit >= QUIET_MS,
        signal,
        skipped: () => writeOffset(offsetFile, clock),
        steps: () => steps,
      })
    }
    finally {
      await built.host.stop()
    }
    const realMs = Date.now() - started
    await journal.commit([
      summaryEntry({
        away: scenario.away,
        ownerCalls: chat.ownerCalls(),
        realMs,
        start: scenario.start,
      }),
    ])
    const entries = await journal.query()
    const summary = summarizeTimeline(entries, config.timeZone)
    const timeline = join(run.directory, 'timeline.md')
    writeFileSync(timeline, summary.markdown)
    write(`${scenario.days} virtual days in ${(realMs / 1000).toFixed(1)} s (${ended}): ${summary.steps} model steps, ${chat.ownerCalls()} owner model calls.\nTimeline: ${timeline}\n`)
    return {
      awayMessages: summary.awayMessages,
      directory: run.directory,
      ended,
      herMessages: summary.herMessages,
      ownerCalls: chat.ownerCalls(),
      ownerMessages: summary.ownerMessages,
      realMs,
      steps: summary.steps,
      timeline,
    }
  }
  finally {
    await chat.close()
    await journal.close()
  }
}
