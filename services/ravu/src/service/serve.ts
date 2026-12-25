import type { RavuHome } from '../config'
import type { Program } from '../plugins'

import process from 'node:process'

import { join } from 'node:path'

import { errorMessageFrom } from '@moeru/std/error'
import { systemClock } from '@ravu/core'
import { createSqliteJournal } from '@ravu/journal/sqlite'

import { loadConfig } from '../config'
import { createHotReload } from '../plugins'
import { scheduleBackups } from './backup'
import { buildHer } from './build'
import { removePid, writePid } from './pid'

export const serve = async (home: RavuHome, program: Program): Promise<void> => {
  const loaded = loadConfig(home)
  const { config, secrets } = loaded
  const journal = createSqliteJournal({
    path: join(home.data, 'ravu.db'),
  })

  try {
    const built = await buildHer({
      clock: systemClock,
      config,
      environment: loaded.environment,
      home,
      journal,
      program,
      secrets,
    })
    writePid(home.data)

    const stopped = new Promise<void>((resolve) => {
      process.once('SIGINT', resolve)
      process.once('SIGTERM', resolve)
    })

    try {
      await built.host.start()
    }
    catch (error) {
      await built.host.stop()
      const message = errorMessageFrom(error) ?? String(error)
      const failed = built.plugins.find(plugin => plugin.builtIn && message.includes(`'${plugin.name}'`))
      const hint = failed === undefined
        ? ''
        : `\nRun "ravu plugin disable ${failed.name}" to start without it.`
      throw new Error(`${message}${hint}`, { cause: error })
    }
    const hot = createHotReload({
      home,
      host: built.host,
      manifests: built.manifests,
      plugins: built.plugins,
      program,
      workspace: built.workspace,
    })
    const stopBackups = scheduleBackups({
      clock: systemClock,
      data: home.data,
      timeZone: config.timeZone,
      workspace: built.workspace,
    })
    try {
      await stopped
    }
    finally {
      stopBackups()
      hot.close()
      await built.host.stop()
    }
  }
  finally {
    await journal.close()
    removePid(home.data)
  }
}
