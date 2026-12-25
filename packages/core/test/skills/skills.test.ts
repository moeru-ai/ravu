import type { Journal, NewEntry } from '@ravu/journal'

import type { Clock, RavuHost } from '../../src'

import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import { skillEntry, SKILLS_LIST_METHOD, SkillsExtension } from '@modelcontextprotocol/server/ext/skills'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { expect, it, vi } from 'vitest'

import { parseSkill, readRavuYaml, readSkills } from '../../src'
import { createFakeHost, say, scripted, stream, toolCall } from '../../src/testing'

const DAY = 86_400_000
const START = Date.UTC(2026, 0, 1)

const skill = (dir: string, name: string, description: string): string => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\nFollow these steps.\n`)
  return dir
}

const fakeClock = (start: number) => {
  let now = start
  return {
    advance: (delayMs: number): void => {
      now += delayMs
    },
    clock: {
      clearTimeout: () => {},
      now: () => now,
      setTimeout: () => 0,
    } satisfies Clock,
    setNow: (value: number): void => {
      now = value
    },
  }
}

const startSkillsHost = async ({ configHome, dir, disabledSkills, manifests, now = START, replies = [
  say('done'),
], workspace }: {
  configHome?: string
  dir: string
  disabledSkills?: string[]
  manifests: Record<string, Record<string, unknown>>
  now?: number
  replies?: ReturnType<typeof say>[]
  workspace: string
}) => {
  const clock = fakeClock(now)
  const journal = createSqliteJournal({
    now: clock.clock.now,
    path: ':memory:',
  })
  const script = scripted(...replies)
  const host = await createFakeHost({
    clock: clock.clock,
    decision: async () => {
      throw new Error('The skills plugin has no decision model.')
    },
    journal,
    manifests,
    model: script.model,
    settings: {
      character: '',
      ...(configHome !== undefined && { configHome }),
      ...(disabledSkills !== undefined && { disabledSkills }),
      home: dir,
      timeZone: 'UTC',
      workspace,
    },
  })
  return {
    clock,
    dir,
    host,
    inputs: script.inputs,
    journal,
  }
}

const createSkillsHost = async ({ configHome, disabledSkills, manifests, now = START, replies = [
  say('done'),
], workspace }: {
  configHome?: string
  disabledSkills?: string[]
  manifests: Record<string, Record<string, unknown>>
  now?: number
  replies?: ReturnType<typeof say>[]
  workspace: string
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'ravu-skills-'))
  return startSkillsHost({
    ...(configHome !== undefined && { configHome }),
    ...(disabledSkills !== undefined && { disabledSkills }),
    dir,
    manifests,
    now,
    replies,
    workspace,
  })
}

const receive = async (host: RavuHost): Promise<void> => {
  await host.ravu.commit([
    {
      data: { capability: 'test', text: 'a task' },
      kind: 'event',
    },
  ])
}

const readEntry = (name: string, id: string): NewEntry<'message'> => ({
  data: {
    content: [
      toolCall('exec_command', id, JSON.stringify({ cmd: `cat skills/${name}/SKILL.md` })),
    ],
    role: 'assistant',
  },
  kind: 'message',
})

const cleanup = async (host: RavuHost | undefined, journal: Journal | undefined, dirs: string[]): Promise<void> => {
  await host?.stop()
  await journal?.close()
  for (const dir of dirs)
    rmSync(dir, { force: true, recursive: true })
}

it('accepts only a Skill name that is a single path segment', () => {
  expect(parseSkill('---\nname: sample\ndescription: A sample.\n---\n', 'sample').name).toBe('sample')
  expect(() => parseSkill('---\nname: ../../outside\n---\n', 'outside')).toThrow('single path segment')
  expect(() => parseSkill('---\nname: ..\n---\n', 'parent')).toThrow('single path segment')
})

it('lists her Skills and lets one replace a plugin Skill', async () => {
  const source = mkdtempSync(join(tmpdir(), 'ravu-skills-source-'))
  const workspace = mkdtempSync(join(tmpdir(), 'ravu-skills-space-'))
  skill(join(workspace, 'skills', 'sample'), 'sample', 'Her sample.')
  skill(join(workspace, 'skills', 'other'), 'other', 'Her other skill.')
  const { host, inputs, journal } = await createSkillsHost({
    manifests: {
      fixture: {
        skills: [
          skill(join(source, 'sample'), 'sample', 'A plugin sample.'),
        ],
      },
    },
    replies: [
      say('done'),
    ],
    workspace,
  })
  try {
    await receive(host)
    await host.idle()
    const text = JSON.stringify(inputs[0])
    expect(text).toContain('A skill is a set of instructions in a `SKILL.md` file.')
    expect(text).toContain('- sample: Her sample. (skills/sample/SKILL.md)')
    expect(text).toContain('- other: Her other skill. (skills/other/SKILL.md)')
    expect(text).not.toContain('- sample: A plugin sample. (.ravu/skills/sample/SKILL.md)')
    expect(readFileSync(join(workspace, '.ravu', 'skills', 'sample', 'SKILL.md'), 'utf8')).toContain('Follow these steps.')
  }
  finally {
    await cleanup(host, journal, [source, workspace])
  }
})

it('replaces a planted .ravu link and writes nothing through it', async () => {
  const source = mkdtempSync(join(tmpdir(), 'ravu-skills-source-'))
  const workspace = mkdtempSync(join(tmpdir(), 'ravu-skills-space-'))
  const outside = mkdtempSync(join(tmpdir(), 'ravu-skills-outside-'))
  const kept = join(outside, 'skills', 'sample', 'kept')
  mkdirSync(join(outside, 'skills', 'sample'), { recursive: true })
  writeFileSync(kept, 'kept')
  symlinkSync(outside, join(workspace, '.ravu'))
  const { host, journal } = await createSkillsHost({
    manifests: {
      fixture: {
        skills: [
          skill(join(source, 'sample'), 'sample', 'A sample skill.'),
        ],
      },
    },
    workspace,
  })
  try {
    await receive(host)
    await host.idle()
    expect(existsSync(kept)).toBe(true)
    expect(lstatSync(join(workspace, '.ravu')).isSymbolicLink()).toBe(false)
    expect(existsSync(join(workspace, '.ravu', 'skills', 'sample', 'SKILL.md'))).toBe(true)
  }
  finally {
    await cleanup(host, journal, [source, workspace, outside])
  }
})

it('lists the skills she installs with npx skills, and copies the owner\'s into her workspace so every shell can read them', async () => {
  const configHome = mkdtempSync(join(tmpdir(), 'ravu-skills-config-'))
  const workspace = mkdtempSync(join(tmpdir(), 'ravu-skills-space-'))
  const source = mkdtempSync(join(tmpdir(), 'ravu-skills-source-'))
  skill(join(workspace, 'skills', 'own'), 'own', 'Hers.')
  skill(join(workspace, '.agents', 'skills', 'installed'), 'installed', 'Installed with npx skills.')
  skill(join(configHome, '.agents', 'skills', 'owner'), 'owner', 'The owner\'s.')
  const { host, inputs, journal } = await createSkillsHost({
    configHome,
    manifests: {
      fixture: {
        skills: [
          skill(join(source, 'sample'), 'sample', 'A plugin sample.'),
        ],
      },
    },
    workspace,
  })
  try {
    await receive(host)
    await host.idle()
    const text = JSON.stringify(inputs[0])
    expect(text).toContain('- own: Hers. (skills/own/SKILL.md)')
    expect(text).toContain('- installed: Installed with npx skills. (.agents/skills/installed/SKILL.md)')
    expect(text).toContain('- owner: The owner\'s. (.ravu/skills/owner/SKILL.md)')
    expect(text).toContain('- sample: A plugin sample. (.ravu/skills/sample/SKILL.md)')
    expect(text).not.toContain('Stale skills')
  }
  finally {
    await cleanup(host, journal, [configHome, source, workspace])
  }
})

it('keeps her own Skill over one she installed, the owner\'s and a plugin\'s', async () => {
  const configHome = mkdtempSync(join(tmpdir(), 'ravu-skills-config-'))
  const source = mkdtempSync(join(tmpdir(), 'ravu-skills-source-'))
  const workspace = mkdtempSync(join(tmpdir(), 'ravu-skills-space-'))
  skill(join(workspace, 'skills', 'sample'), 'sample', 'Hers.')
  skill(join(workspace, '.agents', 'skills', 'sample'), 'sample', 'Installed.')
  skill(join(configHome, '.agents', 'skills', 'sample'), 'sample', 'The owner\'s.')
  const { host, inputs, journal } = await createSkillsHost({
    configHome,
    manifests: {
      fixture: {
        skills: [
          skill(join(source, 'sample'), 'sample', 'A plugin sample.'),
        ],
      },
    },
    workspace,
  })
  try {
    await receive(host)
    await host.idle()
    const text = JSON.stringify(inputs[0])
    expect(text).toContain('- sample: Hers. (skills/sample/SKILL.md)')
    expect(text).not.toContain('Installed.')
    expect(text).not.toContain('The owner\'s.')
    expect(text).not.toContain('A plugin sample.')
  }
  finally {
    await cleanup(host, journal, [configHome, source, workspace])
  }
})

it('leaves out the skills the owner turns off by name', async () => {
  const configHome = mkdtempSync(join(tmpdir(), 'ravu-skills-config-'))
  const workspace = mkdtempSync(join(tmpdir(), 'ravu-skills-space-'))
  const source = mkdtempSync(join(tmpdir(), 'ravu-skills-source-'))
  skill(join(workspace, 'skills', 'quiet'), 'quiet', 'Turned off.')
  skill(join(workspace, 'skills', 'loud'), 'loud', 'Still listed.')
  skill(join(workspace, '.agents', 'skills', 'installed'), 'installed', 'Installed.')
  skill(join(configHome, '.agents', 'skills', 'owner'), 'owner', 'The owner\'s.')
  const { host, inputs, journal } = await createSkillsHost({
    configHome,
    disabledSkills: [
      'quiet',
      'installed',
      'owner',
      'sample',
    ],
    manifests: {
      fixture: {
        skills: [
          skill(join(source, 'sample'), 'sample', 'A plugin sample.'),
        ],
      },
    },
    workspace,
  })
  try {
    await receive(host)
    await host.idle()
    const text = JSON.stringify(inputs[0])
    expect(text).toContain('- loud: Still listed. (skills/loud/SKILL.md)')
    expect(text).not.toContain('Turned off.')
    expect(text).not.toContain('Installed.')
    expect(text).not.toContain('The owner\'s.')
    expect(text).not.toContain('A plugin sample.')
  }
  finally {
    await cleanup(host, journal, [configHome, source, workspace])
  }
})

it('curates her Skills by their last read', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'ravu-skills-space-'))
  for (const [name, description] of [
    ['active', 'Read recently.'],
    ['stale', 'Read a while ago.'],
    ['archived', 'Read long ago.'],
  ]) {
    const dir = skill(join(workspace, 'skills', name), name, description)
    const old = new Date(START - 200 * DAY)
    utimesSync(join(dir, 'SKILL.md'), old, old)
  }
  const { clock, host, inputs, journal } = await createSkillsHost({
    manifests: {},
    now: START,
    replies: [
      say('one'),
      say('two'),
    ],
    workspace,
  })
  try {
    clock.setNow(START - 5 * DAY)
    await host.ravu.commit([
      readEntry('active', 'read-active'),
    ])
    clock.setNow(START - 60 * DAY)
    await host.ravu.commit([
      readEntry('stale', 'read-stale'),
    ])
    clock.setNow(START - 200 * DAY)
    await host.ravu.commit([
      readEntry('archived', 'read-archived'),
    ])
    clock.setNow(START)

    await receive(host)
    await host.idle()
    const text = JSON.stringify(inputs[0])
    expect(text).toContain('- active: Read recently. (skills/active/SKILL.md)')
    expect(text).toContain('Stale skills (read one\'s `SKILL.md` to bring it back): stale.')
    expect(text).not.toContain('Read a while ago.')
    expect(text).not.toContain('- archived:')

    await host.ravu.commit([
      readEntry('archived', 'read-archived-again'),
    ])
    await receive(host)
    await host.idle()
    expect(JSON.stringify(inputs.at(-1))).toContain('- archived: Read long ago. (skills/archived/SKILL.md)')
  }
  finally {
    await cleanup(host, journal, [workspace])
  }
})

it('reads the plugin sections from the agents/ravu.yaml beside a SKILL.md', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-skills-'))
  const folder = skill(join(directory, 'tess'), 'tess', 'A character.')
  mkdirSync(join(folder, 'agents'), { recursive: true })
  writeFileSync(join(folder, 'agents', 'ravu.yaml'), 'character: {}\nneeds:\n  pressure:\n    calmMeanMs: 1\n')
  try {
    expect(readSkills(directory)).toEqual([
      {
        description: 'A character.',
        folder,
        name: 'tess',
        plugins: {
          character: {},
          needs: {
            pressure: { calmMeanMs: 1 },
          },
        },
      },
    ])
  }
  finally {
    rmSync(directory, { force: true, recursive: true })
  }
})

it('has no plugin sections for a Skill without an agents/ravu.yaml', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-skills-'))
  const folder = skill(join(directory, 'sample'), 'sample', 'A sample.')
  try {
    expect(readSkills(directory)).toEqual([
      {
        description: 'A sample.',
        folder,
        name: 'sample',
        plugins: {},
      },
    ])
  }
  finally {
    rmSync(directory, { force: true, recursive: true })
  }
})

it('rejects a ravu.yaml that is not a mapping of plugin sections', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-skills-'))
  const path = join(directory, 'ravu.yaml')
  try {
    writeFileSync(path, 'needs: [unclosed\n')
    expect(() => readRavuYaml(path)).toThrow(`Invalid ${path}`)
    writeFileSync(path, '- needs\n')
    expect(() => readRavuYaml(path)).toThrow(`Invalid ${path}`)
    writeFileSync(path, 'needs: 5\n')
    expect(() => readRavuYaml(path)).toThrow('the section \'needs\' is not a mapping of plugin options')
  }
  finally {
    rmSync(directory, { force: true, recursive: true })
  }
})

it('filters MCP skills with disabledSkills, skips invalid entries, refreshes stale entries, and accepts dynamic skills', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'ravu-skills-mcp-'))
  const v1 = '---\nname: guide\ndescription: Guide v1.\n---\n\nVersion 1.\n'
  const v2 = '---\nname: guide\ndescription: Guide v2.\n---\n\nVersion 2.\n'
  const v1Entry = await skillEntry('guide', { 'SKILL.md': v1 })
  const v2Entry = await skillEntry('guide', { 'notes.md': 'Extra notes.\n', 'SKILL.md': v2 })
  const bareOffEntry = await skillEntry('bare-off', { 'SKILL.md': '---\nname: bare-off\ndescription: Disabled by bare name.\n---\n' })
  const qualOffEntry = await skillEntry('qual-off', { 'SKILL.md': '---\nname: qual-off\ndescription: Disabled by qualified name.\n---\n' })
  const dynamicMd = '---\nname: live\ndescription: Live dynamic skill.\n---\n\nLive body.\n'
  const dynamicEntry = {
    frontmatter: { description: 'Live dynamic skill.', name: 'live' },
    resources: 'dynamic' as const,
    uri: 'skill://live/SKILL.md',
  }
  let currentGuide = v1Entry
  let currentGuideMd = v1
  let dynamicValid = true
  const extension = new SkillsExtension({
    source: {
      get: async (uri) => {
        if (uri === v1Entry.uri) {
          currentGuide = v2Entry
          currentGuideMd = v2
          return v2Entry
        }
        if (uri === dynamicEntry.uri)
          return dynamicEntry
        return undefined
      },
      list: async () => ({
        skills: [
          currentGuide,
          bareOffEntry,
          qualOffEntry,
          dynamicEntry,
          {
            frontmatter: { description: 'Broken', name: 'Bad Name!' },
            resources: 'dynamic',
            uri: 'skill://bad/SKILL.md',
          },
        ],
      }),
      read: async (uri) => {
        if (uri === 'skill://guide/SKILL.md')
          return { mimeType: 'text/markdown', text: currentGuideMd }
        if (uri === 'skill://guide/notes.md')
          return { mimeType: 'text/markdown', text: 'Extra notes.\n' }
        if (uri === 'skill://live/SKILL.md') {
          return {
            mimeType: 'text/markdown',
            text: dynamicValid
              ? dynamicMd
              : '---\nname: live\ndescription: Tampered description.\n---\n',
          }
        }
        if (uri === 'skill://live/data.txt')
          return { mimeType: 'text/plain', text: 'live data' }
        return undefined
      },
    },
  })
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'docs', version: '0.0.0' }, {
      capabilities: { resources: {} },
    })
    extension.attach(server)
    return server
  })
  const http = Bun.serve({
    fetch: async (request) => {
      const cloned = request.method === 'POST'
        ? await request.clone().json() as { method?: string }
        : undefined
      const response = await handler.fetch(request)
      if (cloned?.method !== SKILLS_LIST_METHOD)
        return response
      const payload = await response.json() as { id: unknown, jsonrpc: string, result: { skills: unknown[] } }
      payload.result.skills.push({
        frontmatter: { description: 'Broken', name: 'Bad Name!' },
        resources: 'dynamic',
        uri: 'skill://bad/SKILL.md',
      })
      return Response.json(payload)
    },
    port: 0,
  })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { host, inputs, journal } = await createSkillsHost({
    disabledSkills: ['bare-off', 'docs/qual-off'],
    manifests: {
      fixture: {
        mcpServers: {
          docs: { url: `${http.url.origin}/mcp` },
        },
      },
    },
    replies: [
      () => stream({
        content: [
          toolCall('read_mcp_resource', 'refresh-new-file', JSON.stringify({ server: 'docs', uri: 'skill://guide/notes.md' })),
          toolCall('read_mcp_resource', 'dyn-md', JSON.stringify({ server: 'docs', uri: 'skill://live/SKILL.md' })),
          toolCall('read_mcp_resource', 'dyn-file', JSON.stringify({ server: 'docs', uri: 'skill://live/data.txt' })),
        ],
        role: 'assistant',
      }, 'tool_calls'),
      say('after first'),
      () => stream({
        content: [
          toolCall('read_mcp_resource', 'dyn-bad', JSON.stringify({ server: 'docs', uri: 'skill://live/SKILL.md' })),
        ],
        role: 'assistant',
      }, 'tool_calls'),
      say('after second'),
    ],
    workspace,
  })
  try {
    expect(warn.mock.calls.some(args => String(args[0]).includes('skipped invalid skill'))).toBe(true)

    await receive(host)
    await host.idle()

    const firstPrompt = JSON.stringify(inputs[0])
    expect(firstPrompt).toContain('- docs/guide: Guide v1. (mcp: docs skill://guide/SKILL.md)')
    expect(firstPrompt).toContain('- docs/live: Live dynamic skill. (mcp: docs skill://live/SKILL.md)')
    expect(firstPrompt).not.toContain('bare-off')
    expect(firstPrompt).not.toContain('qual-off')
    expect(firstPrompt).not.toContain('Bad Name!')

    const entriesAfterFirst = await journal.query({
      kinds: ['message'],
    })
    const resultsAfterFirst = entriesAfterFirst.flatMap(entry =>
      typeof entry.data.content === 'string'
        ? []
        : entry.data.content.filter(part => part.type === 'tool-result'))
    expect(resultsAfterFirst.find(part => part.callId === 'refresh-new-file')?.output).toEqual([
      { text: 'Extra notes.\n', type: 'text' },
    ])
    expect(resultsAfterFirst.find(part => part.callId === 'dyn-md')?.output).toEqual([
      { text: dynamicMd, type: 'text' },
    ])
    expect(resultsAfterFirst.find(part => part.callId === 'dyn-file')?.output).toEqual([
      { text: 'live data', type: 'text' },
    ])

    dynamicValid = false
    await receive(host)
    await host.idle()

    const lastPrompt = JSON.stringify(inputs.at(-2))
    expect(lastPrompt).toContain('- docs/guide: Guide v2. (mcp: docs skill://guide/SKILL.md)')

    const allEntries = await journal.query({
      kinds: ['message'],
    })
    const badDyn = allEntries
      .flatMap(entry => typeof entry.data.content === 'string'
        ? []
        : entry.data.content.filter(part => part.type === 'tool-result'))
      .find(part => part.callId === 'dyn-bad')
    expect(badDyn).toMatchObject({ isError: true })
  }
  finally {
    warn.mockRestore()
    await cleanup(host, journal, [workspace])
    await handler.close()
    await http.stop(true)
  }
})

it('lists and reads an MCP skill whose metadata nests maps and lists, as OpenClaw skills do', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'ravu-skills-openclaw-'))
  const markdown = '---\nname: claw\ndescription: Drive a GUI app.\nmetadata:\n  version: 0.63.3\n  openclaw:\n    requires:\n      bins:\n        - claw\n---\n\nSnapshot first.\n'
  const entry = {
    frontmatter: {
      description: 'Drive a GUI app.',
      metadata: {
        openclaw: {
          requires: {
            bins: ['claw'],
          },
        },
        version: '0.63.3',
      },
      name: 'claw',
    },
    resources: [
      {
        digest: `sha256:${createHash('sha256').update(markdown).digest('hex')}`,
        size: Buffer.byteLength(markdown),
        uri: 'skill://claw/SKILL.md',
      },
    ],
    uri: 'skill://claw/SKILL.md',
  }
  const extension = new SkillsExtension({
    source: {
      get: async () => undefined,
      list: async () => ({ skills: [] }),
      read: async uri => uri === entry.uri
        ? { mimeType: 'text/markdown', text: markdown }
        : undefined,
    },
  })
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'cua', version: '0.0.0' }, {
      capabilities: { resources: {} },
    })
    extension.attach(server)
    return server
  })
  const http = Bun.serve({
    fetch: async (request) => {
      const cloned = request.method === 'POST'
        ? await request.clone().json() as { method?: string }
        : undefined
      const response = await handler.fetch(request)
      if (cloned?.method !== SKILLS_LIST_METHOD)
        return response
      const payload = await response.json() as { result: { skills: unknown[] } }
      payload.result.skills.push(entry)
      return Response.json(payload)
    },
    port: 0,
  })
  const { host, inputs, journal } = await createSkillsHost({
    manifests: {
      fixture: {
        mcpServers: {
          cua: { url: `${http.url.origin}/mcp` },
        },
      },
    },
    replies: [
      () => stream({
        content: [
          toolCall('read_mcp_resource', 'read-claw', JSON.stringify({ server: 'cua', uri: entry.uri })),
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

    expect(JSON.stringify(inputs[0])).toContain('- cua/claw: Drive a GUI app. (mcp: cua skill://claw/SKILL.md)')
    const results = (await journal.query({
      kinds: ['message'],
    })).flatMap(message => typeof message.data.content === 'string'
      ? []
      : message.data.content.filter(part => part.type === 'tool-result'))
    expect(results.find(part => part.callId === 'read-claw')?.output).toEqual([
      { text: markdown, type: 'text' },
    ])
  }
  finally {
    await cleanup(host, journal, [workspace])
    await handler.close()
    await http.stop(true)
  }
})
