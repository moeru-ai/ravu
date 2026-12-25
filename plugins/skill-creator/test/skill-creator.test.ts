import type { Clock, RavuHost } from '@ravu/core'
import type { Journal } from '@ravu/journal'

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createFakeHost, say, scripted, stream, toolCall } from '@ravu/core/testing'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { expect, it } from 'vitest'

import skillCreator from '../src'

const START = Date.UTC(2026, 0, 1)

const clock: Clock = {
  clearTimeout: () => {},
  now: () => START,
  setTimeout: () => 0,
}

const calls = (count: number) => () => stream({
  content: Array.from({ length: count }, (_, index) => toolCall('exec_command', `call-${index}`, JSON.stringify({ cmd: 'true' }))),
  role: 'assistant',
}, 'tool_calls')

const skill = (dir: string, name: string): void => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: A sample.\n---\n\nFollow these steps.\n`)
}

const createHost = async ({ replies, workspace }: { replies: ReturnType<typeof say>[], workspace: string }) => {
  const home = mkdtempSync(join(tmpdir(), 'ravu-skill-creator-'))
  const journal = createSqliteJournal({
    now: clock.now,
    path: join(home, 'ravu.db'),
  })
  const { model } = scripted(...replies)
  const host = await createFakeHost({
    clock,
    decision: async () => {
      throw new Error('The skill review plugin has no decision model.')
    },
    journal,
    manifests: {},
    model,
    module: skillCreator,
    settings: {
      character: '',
      home,
      timeZone: 'UTC',
      workspace,
    },
  })
  return {
    host,
    journal,
  }
}

const cleanup = async (host: RavuHost | undefined, journal: Journal | undefined, dirs: string[]): Promise<void> => {
  await host?.stop()
  await journal?.close()
  for (const dir of dirs)
    rmSync(dir, { force: true, recursive: true })
}

const gitOutput = (workspace: string, args: string[]): string => {
  const result = Bun.spawnSync(['git', ...args], {
    cwd: workspace,
    stderr: 'pipe',
    stdout: 'pipe',
  })
  if (result.exitCode !== 0)
    throw new Error(result.stderr.toString())
  return result.stdout.toString()
}

const receive = async (host: RavuHost): Promise<void> => {
  await host.ravu.commit([
    {
      data: { capability: 'test', text: 'a task' },
      kind: 'event',
    },
  ])
}

it('commits only her skills at the end of a turn, naming the turn', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'ravu-skill-creator-space-'))
  skill(join(workspace, 'skills', 'kept'), 'kept')
  writeFileSync(join(workspace, 'notes.txt'), 'not hers to commit')
  const { host, journal } = await createHost({
    replies: [
      say('done'),
    ],
    workspace,
  })
  try {
    await receive(host)
    await host.idle()
    const [start] = (await journal.query({
      kinds: ['turn'],
    })).filter(entry => entry.data.phase === 'start')
    expect(gitOutput(workspace, ['log', '-1', '--format=%s']).trim()).toBe(`Turn ${start.seq}: skills`)
    expect(gitOutput(workspace, ['show', '--name-only', '--format='])).toBe('skills/kept/SKILL.md\n')
    expect(gitOutput(workspace, ['status', '--porcelain', '--untracked-files=all'])).toContain('?? notes.txt')
  }
  finally {
    await cleanup(host, journal, [workspace])
  }
})

it('asks about keeping a Skill after a turn with 8 tool calls, but not after the turn that answers', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'ravu-skill-creator-space-'))
  const { host, journal } = await createHost({
    replies: [
      calls(8),
      say('done'),
      calls(8),
      say('done'),
      say('unused'),
    ],
    workspace,
  })
  try {
    await receive(host)
    await host.idle()
    const events = await journal.query({
      kinds: ['event'],
    })
    const reviews = events.filter(entry => entry.data.text.includes('worth keeping as a Skill'))
    expect(reviews).toHaveLength(1)
    expect(reviews[0].data.text).toContain('8 tool calls')
    const ends = (await journal.query({
      kinds: ['turn'],
    })).filter(entry => entry.data.phase === 'end')
    expect(ends).toHaveLength(2)
  }
  finally {
    await cleanup(host, journal, [workspace])
  }
})

it('does not count idle calls toward the skill review threshold', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'ravu-skill-creator-space-'))
  const { host, journal } = await createHost({
    replies: [
      () => stream({
        content: [
          ...Array.from({ length: 7 }, (_, index) => toolCall('exec_command', `call-${index}`, JSON.stringify({ cmd: 'true' }))),
          toolCall('idle', 'call-idle', '{}'),
        ],
        role: 'assistant',
      }, 'tool_calls'),
      say('done'),
    ],
    workspace,
  })
  try {
    await receive(host)
    await host.idle()
    const events = await journal.query({
      kinds: ['event'],
    })
    expect(events.some(entry => entry.data.text.includes('worth keeping as a Skill'))).toBe(false)
    const ends = (await journal.query({
      kinds: ['turn'],
    })).filter(entry => entry.data.phase === 'end')
    expect(ends).toHaveLength(1)
  }
  finally {
    await cleanup(host, journal, [workspace])
  }
})
