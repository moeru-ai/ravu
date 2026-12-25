import { copyFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { Database } from 'bun:sqlite'
import { expect, it, vi } from 'vitest'

import { createFakeBotApi } from '../../../services/ravugram/test/helpers'
import { makeHome, removeHome, startRavu, writeCharacter, writeConfig, writeRavugramConfig } from './helpers'
import { createDecisionModel, createScriptedModel } from './model'

const FIXTURE = join(import.meta.dirname, 'fixtures/frozen-journal')

const restoreFrozenJournal = async (home: string): Promise<void> => {
  const path = join(home, 'ravu.db')
  await createSqliteJournal({ path }).close()
  const database = new Database(path, { strict: true })
  const insert = database.prepare('INSERT INTO entries (seq, id, kind, v, at, key, caused_by, data) VALUES ($seq, $id, $kind, $v, $at, $key, $causedBy, $data)')
  for (const line of readFileSync(join(FIXTURE, 'journal.jsonl'), 'utf8').trim().split('\n')) {
    const row = JSON.parse(line) as { at: number, causedBy: null | string[], data: unknown, id: string, key: null | string, kind: string, seq: number, v: number }
    insert.run({
      ...row,
      causedBy: row.causedBy === null
        ? null
        : JSON.stringify(row.causedBy),
      data: JSON.stringify(row.data),
    })
  }
  database.close()
  mkdirSync(join(home, 'attachments'), { recursive: true })
  for (const file of readdirSync(FIXTURE).filter(name => name !== 'journal.jsonl'))
    copyFileSync(join(FIXTURE, file), join(home, 'attachments', file))
}

it('replays the frozen Journal and answers a Wake missed while she was down', async () => {
  const home = makeHome()
  const bot = createFakeBotApi()
  const decision = createDecisionModel()
  const model = createScriptedModel(Array.from({ length: 4 }, () => ({ text: 'done' })))
  let app: ReturnType<typeof Bun.spawn> | undefined
  try {
    await restoreFrozenJournal(home)
    writeRavugramConfig(home, bot.apiRoot)
    writeCharacter(home)
    writeConfig(home, {
      decision: {
        apiKey: 'test-key',
        baseURL: `${decision.url.origin}/v1/`,
        model: 'scripted',
        type: 'chat',
      },
      model: {
        apiKey: 'test-key',
        baseURL: `${model.url.origin}/v1/`,
        model: 'scripted',
      },
      plugins: { 'memory-baseline-dreaming': true, 'shell': false },
      timeZone: 'UTC',
    })

    app = startRavu(home)
    await vi.waitFor(() => expect(model.requests.some(request => JSON.stringify(request.input).includes('Water the plants.'))).toBe(true), { timeout: 15_000 })
    const request = model.requests.find(candidate => JSON.stringify(candidate.input).includes('Water the plants.'))!
    const input = JSON.stringify(request.input)
    expect(input).toContain('RAVU said good morning.')
    expect(input).not.toContain('"text":"Morning.","type":"output_text"')
    expect(input).toContain('look at this')
    expect(input).toContain('data:image/png;base64,')
    expect(input).toContain('Tea time.')
    expect(input).toContain('Note: Water the plants. It does not repeat.')
    expect(input).toContain('You are partners with telegram:1 since earlier, because you listened.')
    expect(input).toContain('What stays with you: they were kind to you')
    expect(input).not.toContain('telegram:2')
    expect(readFileSync(join(home, 'serve.log'), 'utf8')).not.toMatch(/error/i)
  }
  finally {
    if (app !== undefined && app.exitCode === null)
      app.kill('SIGKILL')
    await app?.exited
    await decision.server.stop(true)
    await model.server.stop(true)
    await bot.stop()
    removeHome(home)
  }
})
