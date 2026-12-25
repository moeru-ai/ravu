import type { NewEntry } from '@ravu/journal'

import process from 'node:process'

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { journalCommand } from '../src/journal'
import { pidFile } from '../src/service/pid'
import { statusCommand } from '../src/service/status'
import { executeRavu, makeHome, removeHome, runRavu, writeConfig, writePlugin } from './helpers'

const started = Date.UTC(2026, 0, 2, 3, 4, 5)

interface Sink {
  text: () => string
  write: (text: string) => void
}

const sink = (): Sink => {
  let written = ''
  return {
    text: () => written,
    write: (text) => {
      written += text
    },
  }
}

const homes: string[] = []

const openHome = (): string => {
  const home = makeHome()
  homes.push(home)
  mkdirSync(join(home, 'runtime'), { recursive: true })
  return home
}

const runAsOwner = (home: string): void => {
  writeFileSync(pidFile(home), `${process.pid}\n`)
}

const writeJournal = async (home: string, entries: { at: number, entry: NewEntry }[]): Promise<void> => {
  let now = started
  const journal = createSqliteJournal({
    now: () => now,
    path: join(home, 'ravu.db'),
  })
  for (const { at, entry } of entries) {
    now = at
    await journal.commit([entry])
  }
  await journal.close()
}

const entry = (data: NewEntry['data'], kind: NewEntry['kind']): NewEntry => ({ data, kind }) as NewEntry

afterEach(() => {
  for (const home of homes.splice(0))
    removeHome(home)
})

describe('ravu status', () => {
  it('says she is thinking after a turn starts and idle after it ends', async () => {
    const home = openHome()
    runAsOwner(home)
    await writeJournal(home, [
      {
        at: started,
        entry: entry({ phase: 'start' }, 'turn'),
      },
    ])
    const thinking = sink()
    await statusCommand({ config: home, data: home, fromEnv: true }, {
      now: () => started + 4000,
      stdout: thinking,
    })
    expect(thinking.text().split('\n')[0]).toBe('running · thinking for 4s')

    await writeJournal(home, [
      {
        at: started + 5000,
        entry: entry({ phase: 'end', status: 'done' }, 'turn'),
      },
    ])
    const idle = sink()
    await statusCommand({ config: home, data: home, fromEnv: true }, {
      now: () => started + 6000,
      stdout: idle,
    })
    expect(idle.text().split('\n')[0]).toBe('running · idle')
  })

  it('names the tool she is running and how long', async () => {
    const home = openHome()
    runAsOwner(home)
    await writeJournal(home, [
      {
        at: started,
        entry: entry({
          content: [
            {
              arguments: '{"chat_id":1}',
              callId: 'call-1',
              name: 'telegram__send',
              type: 'tool-call',
            },
          ],
          role: 'assistant',
        }, 'message'),
      },
    ])
    const out = sink()
    await statusCommand({ config: home, data: home, fromEnv: true }, {
      now: () => started + 2500,
      stdout: out,
    })
    expect(out.text().split('\n')[0]).toBe('running · running telegram__send({"chat_id":1}) for 2s')
  })

  it('is thinking again after a tool result', async () => {
    const home = openHome()
    runAsOwner(home)
    await writeJournal(home, [
      {
        at: started,
        entry: entry({
          content: [
            {
              arguments: '{}',
              callId: 'call-1',
              name: 'telegram__open',
              type: 'tool-call',
            },
          ],
          role: 'assistant',
        }, 'message'),
      },
      {
        at: started + 1000,
        entry: entry({
          content: [
            {
              callId: 'call-1',
              output: 'opened',
              type: 'tool-result',
            },
          ],
          role: 'user',
        }, 'message'),
      },
    ])
    const out = sink()
    await statusCommand({ config: home, data: home, fromEnv: true }, {
      now: () => started + 4000,
      stdout: out,
    })
    expect(out.text().split('\n')[0]).toBe('running · thinking for 3s')
  })

  it('shows an outage when she is not running', async () => {
    const home = openHome()
    const out = sink()
    await statusCommand({ config: home, data: home, fromEnv: true }, { stdout: out })
    expect(out.text()).toContain('not running · idle')
    expect(out.text()).toContain('OUTAGE: she is not running. See journalctl --user -u ravu -e')
  })

  it('shows the failed turn and how many failed since the last success', async () => {
    const home = openHome()
    runAsOwner(home)
    await writeJournal(home, [
      {
        at: started,
        entry: entry({ phase: 'end', status: 'done' }, 'turn'),
      },
      {
        at: started + 1000,
        entry: entry({ error: 'the model key is broken', phase: 'end', status: 'failed' }, 'turn'),
      },
      {
        at: started + 2000,
        entry: entry({ error: 'the model key is broken', phase: 'end', status: 'failed' }, 'turn'),
      },
    ])
    const out = sink()
    await statusCommand({ config: home, data: home, fromEnv: true }, { stdout: out })
    expect(out.text()).toContain('OUTAGE: the last turn failed: the model key is broken. 2 turns failed since the last success. See journalctl --user -u ravu -e')
  })

  it('shows a Capability that is down until its recovery', async () => {
    const home = openHome()
    runAsOwner(home)
    await writeJournal(home, [
      {
        at: started,
        entry: entry({ capability: 'telegram', text: 'telegram is unavailable.' }, 'event'),
      },
      {
        at: started + 1000,
        entry: entry({ capability: 'telegram', text: 'telegram is available again.' }, 'event'),
      },
    ])
    const out = sink()
    await statusCommand({ config: home, data: home, fromEnv: true }, { stdout: out })
    expect(out.text()).not.toContain('OUTAGE')

    await writeJournal(home, [
      {
        at: started,
        entry: entry({ capability: 'telegram', text: 'telegram is unavailable.' }, 'event'),
      },
    ])
    const down = sink()
    await statusCommand({ config: home, data: home, fromEnv: true }, { stdout: down })
    expect(down.text()).toContain('OUTAGE: telegram is unavailable. See journalctl --user -u ravu -e')
  })

  it('names the fallback when the last step answered on one', async () => {
    const home = openHome()
    runAsOwner(home)
    await writeJournal(home, [
      {
        at: started,
        entry: entry({ status: 'completed' }, 'step'),
      },
      {
        at: started + 1000,
        entry: entry({ capability: 'model', text: 'main failed (HTTP 401: bad key); answering on backup' }, 'event'),
      },
      {
        at: started + 2000,
        entry: entry({ status: 'completed' }, 'step'),
      },
    ])
    const out = sink()
    await statusCommand({ config: home, data: home, fromEnv: true }, { stdout: out })
    expect(out.text()).toContain('FALLBACK: main failed (HTTP 401: bad key); answering on backup')

    await writeJournal(home, [
      {
        at: started + 3000,
        entry: entry({ status: 'completed' }, 'step'),
      },
    ])
    const later = sink()
    await statusCommand({ config: home, data: home, fromEnv: true }, { stdout: later })
    expect(later.text()).not.toContain('FALLBACK')
  })

  it('reports a plugin whose status fails instead of dropping it', async () => {
    const home = openHome()
    writeConfig(home, {})
    await writePlugin(home, 'broken', { status: './status.ts' }, {
      'status.ts': 'export const status = () => { throw new Error(\'boom\') }\n',
    })
    const out = sink()
    const errors = sink()
    await statusCommand({ config: home, data: home, fromEnv: true }, {
      stderr: errors,
      stdout: out,
    })
    expect(errors.text()).toContain('the plugin \'broken\' failed to report its status: boom')
  })

  it('prints her next Wakes from the wakes plugin, cut to the terminal width', async () => {
    const home = openHome()
    writeConfig(home, { timeZone: 'UTC' })
    runAsOwner(home)
    await writeJournal(home, [
      {
        at: started,
        entry: entry({
          id: 'w-1',
          nextAt: started + 60_000,
          note: 'check the inbox',
          phase: 'set',
          repeat: 'daily 09:00',
          timeZone: 'UTC',
        }, 'wake'),
      },
    ])
    const out = sink()
    await statusCommand({ config: home, data: home, fromEnv: true }, {
      columns: 120,
      now: () => started,
      stdout: out,
    })
    const line = out.text().split('\n').find(candidate => candidate.startsWith('Next Wakes:'))
    expect(line).toContain('w-1 at')
    expect(line).toContain('1 Cron')

    const narrow = sink()
    await statusCommand({ config: home, data: home, fromEnv: true }, {
      columns: 20,
      now: () => started,
      stdout: narrow,
    })
    const cut = narrow.text().split('\n').find(candidate => candidate.startsWith('Next Wakes:'))
    expect(cut?.length).toBeLessThanOrEqual(20)
  })
})

describe('ravu journal', () => {
  const options = { tty: false }

  it('prints one line per entry and hides steps unless asked', async () => {
    const home = openHome()
    writeConfig(home, { timeZone: 'UTC' })
    await writeJournal(home, [
      {
        at: started,
        entry: entry({
          people: ['Alice'],
          scene: 'telegram',
          text: 'hello',
        }, 'event'),
      },
      {
        at: started + 1000,
        entry: entry({
          content: [
            { text: 'on it', type: 'text' },
            {
              arguments: '{"chat_id":1}',
              callId: 'call-1',
              name: 'telegram__send',
              type: 'tool-call',
            },
          ],
          role: 'assistant',
        }, 'message'),
      },
      {
        at: started + 2000,
        entry: entry({
          content: [
            { callId: 'call-1', output: 'sent', type: 'tool-result' },
          ],
          role: 'user',
        }, 'message'),
      },
      {
        at: started + 4000,
        entry: entry({ status: 'completed' }, 'step'),
      },
    ])
    const out = sink()
    const errors = sink()
    await journalCommand({ config: home, data: home, fromEnv: true }, {}, { ...options, stderr: errors, stdout: out })
    expect(errors.text()).toBe('She is not running.\n')
    expect(out.text()).toContain('2026-01-02 03:04:05 · telegram · Alice · hello')
    expect(out.text()).toContain('2026-01-02 03:04:06 · — · her · on it')
    expect(out.text()).toContain('2026-01-02 03:04:06 · — · her · telegram__send({"chat_id":1})')
    expect(out.text()).toContain('2026-01-02 03:04:07 · — · tool · telegram__send result: sent')
    expect(out.text()).not.toContain('step completed')

    const all = await executeRavu(home, ['journal', '--all'])
    expect(all.code).toBe(0)
    expect(all.stdout).toContain('step completed')
  })

  it('filters by scene, person, since and until', async () => {
    const home = openHome()
    writeConfig(home, { timeZone: 'UTC' })
    await writeJournal(home, [
      {
        at: started,
        entry: entry({
          people: ['Alice'],
          scene: 'telegram',
          text: 'from Alice',
        }, 'event'),
      },
      {
        at: started + 1000,
        entry: entry({
          people: ['Bob'],
          scene: 'discord',
          text: 'from Bob',
        }, 'event'),
      },
    ])
    const read = async (args: string[]): Promise<string> => {
      const result = await executeRavu(home, ['journal', ...args])
      expect(result.code).toBe(0)
      return result.stdout
    }
    expect(await read(['--scene', 'telegram'])).toContain('from Alice')
    expect(await read(['--scene', 'telegram'])).not.toContain('from Bob')
    expect(await read(['--person', 'Bob'])).toContain('from Bob')
    expect(await read(['--person', 'Bob'])).not.toContain('from Alice')
    expect(await read([
      '--since',
      '2026-01-02T03:04:05Z',
      '--until',
      '2026-01-02T03:04:05Z',
    ])).toContain('from Alice')
    expect(await read(['--since', '2026-01-02T03:04:06Z'])).toContain('from Bob')
    expect(await read(['--since', '2026-01-02T03:04:06Z'])).not.toContain('from Alice')
    const invalid = await executeRavu(home, ['journal', '--since', 'nope'])
    expect(invalid.code).toBe(1)
    expect(invalid.stderr).toContain('--since needs a date or time')
  })

  it('follows new entries until the signal stops it', async () => {
    const home = openHome()
    writeConfig(home, { timeZone: 'UTC' })
    const path = join(home, 'ravu.db')
    const writer = createSqliteJournal({ path })
    await writer.commit([
      entry({ people: [], scene: 'telegram', text: 'first' }, 'event'),
    ])
    const controller = new AbortController()
    const out = sink()
    const following = journalCommand({ config: home, data: home, fromEnv: true }, { follow: true }, {
      follow: { pollMs: 10, signal: controller.signal },
      stderr: sink(),
      stdout: out,
      tty: false,
    })
    await vi.waitFor(() => expect(out.text()).toContain('first'))
    await writer.commit([
      entry({ people: [], scene: 'telegram', text: 'second' }, 'event'),
    ])
    await vi.waitFor(() => expect(out.text()).toContain('second'))
    await writer.commit([
      entry({
        content: [
          {
            arguments: '{}',
            callId: 'call-1',
            name: 'telegram__send',
            type: 'tool-call',
          },
        ],
        role: 'assistant',
      }, 'message'),
    ])
    await writer.commit([
      entry({
        content: [
          { callId: 'call-1', output: 'sent', type: 'tool-result' },
        ],
        role: 'user',
      }, 'message'),
    ])
    await vi.waitFor(() => expect(out.text()).toContain('telegram__send result: sent'))
    controller.abort()
    await following
    await writer.close()
    expect(out.text()).toContain('first')
    expect(out.text()).toContain('second')
  })
})

describe('writing commands while she runs', () => {
  it('refuses setup, service install and restore while she runs', async () => {
    const home = openHome()
    runAsOwner(home)
    writeConfig(home, {})
    const setup = await runRavu(home, ['setup'])
    expect(setup.code).toBe(1)
    expect(setup.stderr).toContain('She is running as process')
    const enable = await runRavu(home, ['plugin', 'enable', 'wakes'])
    expect(enable.code).toBe(0)
    const remove = await runRavu(home, ['mcp', 'remove', 'telegram'])
    expect(remove.code).toBe(1)
    expect(remove.stderr).toContain('\'telegram\' comes from the plugin \'telegram\'')
    const service = await runRavu(home, ['service', 'install'])
    expect(service.code).toBe(1)
    expect(service.stderr).toContain('She is running as process')
    const restore = await runRavu(home, ['restore', '2026-01-02'])
    expect(restore.code).toBe(1)
    expect(restore.stderr).toContain('She is running as process')
    const list = await runRavu(home, ['mcp', 'list'])
    expect(list.code).toBe(0)
    expect(list.stdout).toContain('telegram\tplugin telegram\tconfigured')
    expect(list.stdout).toContain('She is running as process')
  })
})
