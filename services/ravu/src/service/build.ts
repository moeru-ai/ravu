import type { Clock, Manifests, RavuHost } from '@ravu/core'
import type { Journal } from '@ravu/journal'
import type { LanguageModel } from '@xsai/text'

import type { ConfigFile, McpServerConfig, RavuHome } from '../config'
import type { Plugin, Program } from '../plugins'

import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { createRavuHost } from '@ravu/core'
import { createFallbackModel } from '@ravu/providers'
import { createResilientModel, resilientFetch } from '@ravu/resilience'
import { decisions, systemone, toDecisionModel } from '@xsai/decide'
import { maxSteps } from '@xsai/text'

import { readCharacter } from '../character'
import { createLanguageModel, resolveDecisionConfig, resolveWorkspace, serverSearch } from '../config'
import { loadPlugins, manifestsFor, pluginModuleOptions } from '../plugins'

export interface BuildHerOptions {
  clock: Clock
  config: ConfigFile
  environment: Record<string, string | undefined>
  home: RavuHome
  journal: Journal
  /** The servers to connect, replacing those from the config and her card. */
  mcpServers?: Record<string, McpServerConfig>
  /** Her model, replacing the one the config sets. */
  model?: LanguageModel
  program: Program
  secrets: Set<string>
}

export interface BuiltHer {
  host: RavuHost
  manifests: Manifests
  plugins: Plugin[]
  workspace: string
}

const copyStartingSkills = (from: string, to: string): void => {
  if (!existsSync(from) || existsSync(to))
    return
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.isDirectory() && existsSync(join(from, entry.name, 'SKILL.md')))
      cpSync(join(from, entry.name), join(to, entry.name), { recursive: true })
  }
}

export const buildHer = async ({ clock, config, environment, home, journal, mcpServers, model: herModel, program, secrets }: BuildHerOptions): Promise<BuiltHer> => {
  const chosen = config.model
  if (chosen === undefined)
    throw new Error('No model is set. Run `ravu setup`.')
  const character = readCharacter(home, config.character)
  mkdirSync(join(home.data, 'plugins'), { recursive: true })
  mkdirSync(join(home.data, 'runtime'), { recursive: true })
  const workspace = resolveWorkspace(config.workspace, home)
  mkdirSync(workspace, { recursive: true })
  copyStartingSkills(join(character.folder, 'references'), join(workspace, 'skills'))
  const plugins = loadPlugins({
    character,
    environment,
    home,
    pluginsConfig: config.plugins,
    secrets,
    workspace,
  })
  const manifests = mcpServers === undefined
    ? manifestsFor(plugins, config.mcpServers, program)
    : {
        mcp: { mcpServers },
      }

  const decision = resolveDecisionConfig({ decision: config.decision, model: chosen })
  const decisionModel = decision.api === 'codex' || decision.type === 'chat'
    ? toDecisionModel(createLanguageModel(decision, resilientFetch, undefined, home.config))
    : decision.type === 'systemone'
      ? systemone({ ...decision, fetch: resilientFetch })
      : decisions({ ...decision, fetch: resilientFetch })

  const search = serverSearch(chosen)
  const model = herModel ?? createResilientModel({
    model: createFallbackModel({
      fallbacks: config.fallbackModels.map(fallback => ({
        model: createLanguageModel(fallback, resilientFetch, serverSearch(fallback), home.config),
        name: fallback.model,
      })),
      main: {
        model: createLanguageModel(chosen, resilientFetch, search, home.config),
        name: chosen.model,
      },
      onSwitch: async ({ from, reason, to }) => {
        const text = `${from} failed (${reason}); answering on ${to}`
        console.warn(`[ravu/model] ${text}`)
        await journal.commit([
          {
            data: { capability: 'model', text },
            kind: 'event',
          },
        ])
      },
    }),
  })

  const host = createRavuHost({
    character: character.text,
    clock,
    configHome: home.config,
    contextWindow: chosen.contextWindow,
    decision: decisionModel,
    disabledSkills: config.disabledSkills,
    home: home.data,
    journal,
    manifests,
    mcp: {
      ...(typeof config.plugins.mcp === 'object'
        ? config.plugins.mcp
        : {}),
      ...character.plugins.mcp,
    },
    model,
    providerSearch: search !== undefined,
    secrets: [...secrets],
    stopWhen: maxSteps(16),
    timeZone: config.timeZone,
    workspace,
  })
  for (const module of await pluginModuleOptions(plugins))
    await host.add(module.name, module.module, module.options)
  return {
    host,
    manifests,
    plugins,
    workspace,
  }
}
