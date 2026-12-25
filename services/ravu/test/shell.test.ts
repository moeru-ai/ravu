import type { LanguageModel, TextEvent } from '@xsai/text'

import process from 'node:process'

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import shellModule, { shellBackendKey } from '@ravu/plugin-shell'

import { createRavuHost } from '@ravu/core'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { runningPid } from '../src/service/pid'
import { fakeExecutable, makeHome, removeHome, startRavu, writeCharacter, writeConfig } from './helpers'

const model: LanguageModel = () => new ReadableStream<TextEvent>({
  start: (controller) => {
    controller.enqueue({
      message: { content: '', role: 'assistant' },
      reason: 'stop',
      status: 'completed',
      type: 'step.end',
    })
    controller.close()
  },
})

const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0))
    rmSync(home, { force: true, recursive: true })
})

describe('her shell backend', () => {
  it('never calls docker when the chosen shell is local', async () => {
    const home = makeHome()
    homes.push(home)
    writeCharacter(home)
    writeConfig(home, {
      model: { apiKey: 'test-key', baseURL: 'http://127.0.0.1:1/v1/', model: 'scripted' },
      plugins: { telegram: false, workspace: false },
    })
    const bin = join(home, 'bin')
    const calls = join(home, 'docker.log')
    mkdirSync(bin, { recursive: true })
    fakeExecutable(join(bin, 'docker'), `echo "docker $@" >> "${calls}"`)

    const app = startRavu(home, { PATH: `${bin}:${process.env.PATH ?? ''}` })
    try {
      await vi.waitFor(() => expect(runningPid(home)).toBe(app.pid), { timeout: 30_000 })

      app.kill('SIGTERM')
      await app.exited

      expect(existsSync(calls)
        ? readFileSync(calls, 'utf8')
        : '').toBe('')
    }
    finally {
      if (app.exitCode === null)
        app.kill('SIGKILL')
      await app.exited
      removeHome(home)
    }
  })

  it('cleans up the chosen backend when the host stops', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ravu-shell-backend-'))
    homes.push(home)
    const workspace = join(home, 'workspace')
    mkdirSync(workspace, { recursive: true })
    const journal = createSqliteJournal({ path: ':memory:' })
    const host = createRavuHost({
      character: 'A card.',
      home,
      journal,
      model,
      timeZone: 'UTC',
      workspace,
    })
    const cleaned: string[] = []
    await host.add('test-backend', ({ provide }) => {
      provide(shellBackendKey('local'), {
        build: () => ({
          cleanup: () => {
            cleaned.push('cleanup')
          },
          contained: true,
          spawn: () => ({ argv: [], env: {} }),
        }),
        dependsOn: {},
      })
    })
    await host.add('shell', shellModule, { backend: 'local' })

    await host.start()
    await host.stop()

    expect(cleaned).toEqual(['cleanup'])
    await journal.close()
  })
})
