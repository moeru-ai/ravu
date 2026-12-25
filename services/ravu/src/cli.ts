#!/usr/bin/env bun
/* eslint-disable @masknet/no-top-level -- this file is a program */
import type { CliIo } from '@moeru/cliff'

import type { RavuHome } from './config'
import type { Program } from './plugins'

import process from 'node:process'

import { join } from 'node:path'

import { createCli, defineCommand } from '@moeru/cliff'
import { cacParser } from '@moeru/cliff/parsers/cac'
import { errorMessageFrom } from '@moeru/std/error'
import { attachmentsDirectory } from '@ravu/core'

import ravuPackage from '../package.json' with { type: 'json' }

import { addCharacters, characterId, installPreset, listCharacters, listPresets, listSource, removeCharacter, useCharacter } from './character'
import { readConfigFile, readConfigFileIfValid, resolveRavuHome, resolveWorkspace } from './config'
import { journalCommand } from './journal'
import { addCommand, authCommand, listServers, logoutCommand, removeCommand } from './mcp'
import { addPlugin, listPlugins, removePlugin, runPluginCommand, setPluginEnabled } from './plugins'
import { exportHome, importHome, installService, restore as restoreBackup, runningPid, serve as runServe, statusCommand as showStatus, uninstallService } from './service'
import { Cancelled, connectCommand, modelCommand, doctor as runDoctor, setup as runSetup } from './setup'
import { addSkills, listSkills, removeSkills } from './skills'

const compiled = import.meta.path?.startsWith('/$bunfs/') === true
const program: Program = {
  args: compiled
    ? []
    : [import.meta.path],
  command: process.execPath,
}

const run = async (io: CliIo, action: () => number | Promise<number | void> | void): Promise<number | void> => {
  try {
    return await action()
  }
  catch (error) {
    io.stderr.write(`${errorMessageFrom(error)}\n`)
    return error instanceof Cancelled
      ? 130
      : 1
  }
}

const refuseWhileRunning = (home: RavuHome, action: string): void => {
  const running = runningPid(home.data)
  if (running !== undefined)
    throw new Error(`She is running as process ${running}. Stop her before ${action}.`)
}

const serve = defineCommand({
  action: async ({ io }) => run(io, async () => runServe(resolveRavuHome(), program)),
  description: 'Start her.',
  name: 'serve',
})

const restore = defineCommand({
  action: async ({ args, io }) => run(io, () => {
    const home = resolveRavuHome()
    refuseWhileRunning(home, 'restoring')
    const workspace = resolveWorkspace(readConfigFile(join(home.config, 'config.toml')).workspace, home)
    const directory = restoreBackup({
      data: home.data,
      date: args.date,
      workspace,
    })
    io.stdout.write(`Restored the backup from ${args.date}. The files it replaced are in ${join(directory, 'replaced')}.\n`)
  }),
  arguments: [
    { description: 'Backup to restore.', name: 'date', required: true },
  ],
  description: 'Put a backup back while she is stopped.',
  name: 'restore',
})

const exportCommand = defineCommand({
  action: async ({ args, flags, io }) => run(io, () => {
    const home = resolveRavuHome()
    refuseWhileRunning(home, 'exporting her')
    exportHome({ file: args.file, home, secrets: flags.secrets })
    io.stdout.write(!flags.secrets
      ? `Wrote ${args.file} without keys, tokens or connector sign-ins.\n`
      : `Wrote ${args.file}. It holds her keys and tokens: keep it private.\n`)
  }),
  arguments: [
    { description: 'Archive to write, such as ravu.tar.gz.', name: 'file', required: true },
  ],
  description: 'Pack her config, Journal, stores and Workspace into one archive for another machine.',
  flags: [
    { description: 'Leave out keys, tokens and connector sign-ins.', flag: '--no-secrets' },
  ],
  name: 'export',
})

const importCommand = defineCommand({
  action: async ({ args, io }) => run(io, () => {
    const home = resolveRavuHome()
    refuseWhileRunning(home, 'importing')
    const { secrets, workspace } = importHome({ file: args.file, home })
    io.stdout.write([
      `Imported ${args.file}. Her Workspace is ${workspace}.`,
      secrets
        ? 'Run ravu setup to check each answer and install her service.'
        : 'The archive held no keys: run ravu setup to add them, and ravu mcp add to sign in to connectors again.',
      '',
    ].join('\n'))
  }),
  arguments: [
    { description: 'Archive written by ravu export.', name: 'file', required: true },
  ],
  description: 'Bring her in from an archive that ravu export wrote, while she is stopped.',
  name: 'import',
})

const doctor = defineCommand({
  action: async ({ io }) => run(io, async () => {
    const passed = await runDoctor(resolveRavuHome())
    return passed
      ? 0
      : 1
  }),
  description: 'Check that she can start on this machine.',
  name: 'doctor',
})

const status = defineCommand({
  action: async ({ io }) => run(io, async () => showStatus(resolveRavuHome(), {
    stderr: io.stderr,
    stdout: io.stdout,
  })),
  description: 'Show whether she is running and what she is doing.',
  name: 'status',
})

const journal = defineCommand({
  action: async ({ flags, io, signal }) => run(io, async () => {
    await journalCommand(resolveRavuHome(), flags, {
      follow: { signal },
      stderr: io.stderr,
      stdout: io.stdout,
      tty: io.stdout.isTTY === true && io.stdin?.isTTY === true,
    })
  }),
  description: 'Read her Journal.',
  flags: [
    { description: 'Include steps.', flag: '--all' },
    { description: 'Print new entries as they arrive.', flag: '--follow' },
    { description: 'Start at a date or time.', flag: '--since <time>' },
    { description: 'Stop at a date or time.', flag: '--until <time>' },
    { description: 'Only entries from one Scene.', flag: '--scene <scene>' },
    { description: 'Only entries that involve one person.', flag: '--person <person>' },
  ],
  name: 'journal',
})

const connect = defineCommand({
  action: async ({ args, io }) => run(io, async () => {
    await connectCommand(resolveRavuHome(), { provider: args.provider })
  }),
  arguments: [
    { description: 'Provider to connect.', name: 'provider' },
  ],
  description: 'Add or change a model provider\'s credentials.',
  name: 'connect',
})

const model = defineCommand({
  action: async ({ args, flags, io }) => run(io, async () => {
    await modelCommand(resolveRavuHome(), {
      decision: flags.decision,
      fallback: flags.fallback,
      reference: args.model,
    })
  }),
  arguments: [
    { description: 'Model to use, such as openai/gpt-4.1-mini.', name: 'model' },
  ],
  description: 'Choose her model, decision model or fallback.',
  flags: [
    { description: 'Choose the model for decisions and the guard.', flag: '--decision' },
    { description: 'Choose a fallback model.', flag: '--fallback' },
  ],
  name: 'model',
})

const setup = defineCommand({
  action: async ({ args, flags, io }) => run(io, async () => {
    const home = resolveRavuHome()
    refuseWhileRunning(home, 'changing setup')
    await runSetup(home, program, {
      flags: {
        ...(flags.baseUrl !== undefined && { baseUrl: flags.baseUrl }),
        ...(flags.character !== undefined && { character: flags.character }),
        ...(flags.model !== undefined && { model: flags.model }),
        ...(flags.plugins.length > 0 && { plugins: flags.plugins }),
        ...(flags.provider.length > 0 && { provider: flags.provider }),
        ...(flags.timeZone !== undefined && { timeZone: flags.timeZone }),
      },
      force: flags.force,
      plugin: args.plugin,
      service: flags.service,
    })
  }),
  arguments: [
    { description: 'Plugin to set up on its own.', name: 'plugin' },
  ],
  description: 'Set her up, or change an answer.',
  flags: [
    { description: 'Do not install the systemd user service; start her with ravu serve', flag: '--no-service' },
    { description: 'Run a setup step even when it is already done.', flag: '--force' },
    { description: 'Provider for the step, such as deepseek or edge.', flag: '--provider <provider...>' },
    { description: 'Base URL for a provider that takes one.', flag: '--base-url <url>' },
    { description: 'Model for a provider that takes one.', flag: '--model <model>' },
    { description: 'Character to use.', flag: '--character <name>' },
    { description: 'Time zone, such as Asia/Tokyo.', flag: '--time-zone <zone>' },
    { description: 'Plugins to enable, leaving the others as they are.', flag: '--plugins <name...>' },
  ],
  name: 'setup',
})

const service = defineCommand({
  children: [
    defineCommand({
      action: async ({ io }) => run(io, () => {
        refuseWhileRunning(resolveRavuHome(), 'installing the service')
        installService(program, io.stdout)
      }),
      description: 'Install the systemd user service.',
      name: 'install',
    }),
    defineCommand({
      action: async ({ io }) => run(io, () => uninstallService(io.stdout)),
      description: 'Remove the systemd user service.',
      name: 'uninstall',
    }),
  ],
  description: 'Install or remove the systemd user service.',
  name: 'service',
})

const plugin = defineCommand({
  children: [
    defineCommand({
      action: async ({ args, io }) => run(io, async () => addPlugin(resolveRavuHome(), args.name)),
      arguments: [
        { description: 'Package to install.', name: 'name', required: true },
      ],
      description: 'Install a plugin.',
      name: 'add',
    }),
    defineCommand({
      action: async ({ args, io }) => run(io, async () => removePlugin(resolveRavuHome(), args.name)),
      arguments: [
        { description: 'Plugin to remove.', name: 'name', required: true },
      ],
      description: 'Remove a plugin.',
      name: 'remove',
    }),
    defineCommand({
      action: async ({ io }) => run(io, () => {
        io.stdout.write(`${listPlugins(resolveRavuHome()).join('\n')}\n`)
      }),
      description: 'List the installed plugins.',
      name: 'list',
    }),
    defineCommand({
      action: async ({ args, io }) => run(io, () => setPluginEnabled(resolveRavuHome(), args.name, true)),
      arguments: [
        { description: 'Plugin to enable.', name: 'name', required: true },
      ],
      description: 'Enable a plugin.',
      name: 'enable',
    }),
    defineCommand({
      action: async ({ args, io }) => run(io, () => setPluginEnabled(resolveRavuHome(), args.name, false)),
      arguments: [
        { description: 'Plugin to disable.', name: 'name', required: true },
      ],
      description: 'Disable a plugin.',
      name: 'disable',
    }),
    defineCommand({
      action: async ({ args, io }) => run(io, async () => runPluginCommand(resolveRavuHome(), args.name, args.args)),
      arguments: [
        { description: 'Plugin to run.', name: 'name', required: true },
        { description: 'Arguments for the plugin\'s command.', name: 'args', variadic: true },
      ],
      default: true,
      description: 'Run a plugin\'s command.',
      name: 'run',
      passThrough: true,
    }),
  ],
  description: 'Manage plugins, or run a plugin\'s command.',
  name: 'plugin',
})

const mcp = defineCommand({
  children: [
    defineCommand({
      action: async ({ args, flags, io }) => run(io, async () => {
        await addCommand(resolveRavuHome(), args.name, {
          command: args.command,
          env: flags.env,
          header: flags.header,
          url: flags.url,
        })
      }),
      arguments: [
        { description: 'Server name.', name: 'name', required: true },
        { description: 'Command for a local server.', name: 'command', variadic: true },
      ],
      description: 'Add an MCP server.',
      flags: [
        { description: 'Address of a remote server.', flag: '--url <url>' },
        { description: 'Environment variable for a local server, as KEY=VALUE.', flag: '--env <env...>' },
        { description: 'Header for a remote server, as KEY=VALUE.', flag: '--header <header...>' },
      ],
      name: 'add',
    }),
    defineCommand({
      action: async ({ args, io }) => run(io, async () => {
        await authCommand(resolveRavuHome(), { name: args.name })
      }),
      arguments: [
        { description: 'Server to sign in to.', name: 'name' },
      ],
      description: 'Sign in to a remote MCP server.',
      name: 'auth',
    }),
    defineCommand({
      action: async ({ io }) => run(io, () => listServers(resolveRavuHome(), io.stdout)),
      description: 'List the MCP servers.',
      name: 'list',
    }),
    defineCommand({
      action: async ({ args, io }) => run(io, () => logoutCommand(resolveRavuHome(), args.name)),
      arguments: [
        { description: 'Server to sign out of.', name: 'name', required: true },
      ],
      description: 'Remove a stored sign-in.',
      name: 'logout',
    }),
    defineCommand({
      action: async ({ args, io }) => run(io, () => removeCommand(resolveRavuHome(), args.name)),
      arguments: [
        { description: 'Server to remove.', name: 'name', required: true },
      ],
      description: 'Remove an MCP server.',
      name: 'remove',
    }),
    defineCommand({
      action: async ({ io }) => run(io, async () => {
        const home = resolveRavuHome()
        const { startRavugram } = await import('@ravu/ravugram/server')
        await startRavugram({
          fileRoot: attachmentsDirectory(home.data),
        })
      }),
      description: 'Run the Telegram MCP server.',
      name: 'telegram',
    }),
    defineCommand({
      action: async ({ flags, io }) => run(io, async () => {
        const { startRavufeed } = await import('@ravu/ravufeed/server')
        await startRavufeed({
          readOnly: flags.readOnly === true,
        })
      }),
      description: 'Run the feed MCP server.',
      flags: [
        { description: 'Omit subscribe, unsubscribe and update_feed.', flag: '--read-only' },
      ],
      name: 'feed',
    }),
    defineCommand({
      action: async ({ io }) => run(io, async () => {
        await import('@ravu/ravuchat')
      }),
      description: 'Run the ravuchat MCP server.',
      name: 'ravuchat',
    }),
    defineCommand({
      action: async ({ io }) => run(io, async () => {
        await import('@ravu/ravuhome')
      }),
      description: 'Run the Home Assistant MCP server.',
      name: 'home',
    }),
  ],
  description: 'Manage MCP servers, or run a built-in one.',
  name: 'mcp',
})

const skills = defineCommand({
  children: [
    defineCommand({
      action: async ({ args, io }) => run(io, async () => {
        const names = await addSkills(resolveRavuHome().config, args.source)
        io.stdout.write(`${names.join('\n')}\n`)
      }),
      arguments: [
        { description: 'Repository, URL or directory to install from.', name: 'source', required: true },
      ],
      description: 'Install skills from a source.',
      name: 'add',
    }),
    defineCommand({
      action: async ({ io }) => run(io, async () => {
        const skills = await listSkills(resolveRavuHome().config)
        if (skills.length > 0)
          io.stdout.write(`${skills.map(skill => `${skill.name}: ${skill.description}`).join('\n')}\n`)
      }),
      description: 'List the installed skills.',
      name: 'list',
    }),
    defineCommand({
      action: async ({ args, io }) => run(io, async () => removeSkills(resolveRavuHome().config, args.name)),
      arguments: [
        { description: 'Skill to remove.', name: 'name', required: true },
      ],
      description: 'Remove a skill.',
      name: 'remove',
    }),
  ],
  description: 'Manage the owner\'s skills.',
  name: 'skills',
})

const character = defineCommand({
  children: [
    defineCommand({
      action: async ({ args, flags, io }) => run(io, async () => {
        const home = resolveRavuHome()
        const code = args.source.startsWith('preset:')
          ? args.source.slice('preset:'.length)
          : undefined
        if (flags.list === true) {
          const listed = code === undefined
            ? await listSource(args.source)
            : listPresets().filter(preset => preset.code === code).map(preset => ({ description: preset.description, name: args.source }))
          io.stdout.write(listed.map(character => `${character.name}: ${character.description}\n`).join(''))
          return
        }
        if (code === undefined && (flags.name !== undefined || flags.id !== undefined))
          throw new Error('--name and --id are only for a built-in character.')
        const only = flags.skill.length > 0
          ? flags.skill
          : undefined
        if (code !== undefined && only !== undefined)
          throw new Error('--skill is not for a built-in character.')
        const installPresetNamed = async (preset: string): Promise<string> => {
          const name = flags.name?.trim()
          if (name === undefined || name === '')
            throw new Error('A built-in character needs her name: give it with --name.')
          const id = flags.id ?? characterId(name)
          if (id === '')
            throw new Error('Her name has no Latin letters, so give her files an ID with --id.')
          return installPreset(home, preset, name, id)
        }
        const names = code === undefined
          ? await addCharacters(home, args.source, only)
          : [await installPresetNamed(code)]
        if (flags.use === true) {
          if (names.length !== 1)
            throw new Error(`Installed ${names.join(', ')}; choose one with \`ravu character use\`.`)
          await useCharacter(home, names[0])
        }
        io.stdout.write(`${names.join('\n')}\n`)
      }),
      arguments: [
        { description: 'Repository, URL or directory to install from, or preset:<code> for a built-in character.', name: 'source', required: true },
      ],
      description: 'Install a character from a source.',
      flags: [
        { description: 'List the characters in the source without installing.', flag: '-l, --list' },
        { description: 'Install only these characters from the source.', flag: '-s, --skill <skills...>' },
        { description: 'Use the character once it is installed.', flag: '--use' },
        { description: 'Her name, for a built-in character.', flag: '--name <name>' },
        { description: 'The ID of her files, in Latin letters; by default made from her name.', flag: '--id <id>' },
      ],
      name: 'add',
    }),
    defineCommand({
      action: async ({ io }) => run(io, async () => {
        const home = resolveRavuHome()
        const inUse = readConfigFileIfValid(join(home.config, 'config.toml'))?.character
        const installed = (await listCharacters(home)).map((character) => {
          const mark = character.name === inUse
            ? ' (in use)'
            : ''
          return `${character.name}: ${character.description}${mark}\n`
        })
        const builtIn = listPresets().map(preset => `preset:${preset.code}: ${preset.description}\n`)
        io.stdout.write([
          ...installed,
          ...(installed.length > 0
            ? ['\n']
            : []),
          'Built in, install with `ravu character add preset:<code> --name <name>`:\n',
          ...builtIn,
        ].join(''))
      }),
      description: 'List the installed and built-in characters.',
      name: 'list',
    }),
    defineCommand({
      action: async ({ args, io }) => run(io, async () => removeCharacter(resolveRavuHome(), args.name)),
      arguments: [
        { description: 'Character to remove.', name: 'name', required: true },
      ],
      description: 'Remove a character.',
      name: 'remove',
    }),
    defineCommand({
      action: async ({ args, io }) => run(io, async () => useCharacter(resolveRavuHome(), args.name)),
      arguments: [
        { description: 'Character to use.', name: 'name', required: true },
      ],
      description: 'Choose the character she is.',
      name: 'use',
    }),
  ],
  description: 'Manage her character.',
  name: 'character',
})

export const commands = [
  serve,
  restore,
  doctor,
  status,
  journal,
  connect,
  model,
  setup,
  service,
  plugin,
  skills,
  character,
  exportCommand,
  importCommand,
  mcp,
]

export const cli = createCli({
  children: commands,
  description: ravuPackage.description,
  name: 'ravu',
  parser: cacParser,
  version: `ravu/${ravuPackage.version}`,
})

if (import.meta.main)
  await cli.run()
