import process from 'node:process'

import { readdirSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { writeScenario, writeSimHome } from './helpers'

const repoRoot = resolve(import.meta.dirname, '../../..')
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { force: true, recursive: true })
})

interface FakeModelInputItem {
  type?: string
}

interface FakeModelRequest {
  input: FakeModelInputItem[]
  tools?: unknown[]
}

const sseResponse = (output: unknown[]): Response => {
  const event = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`
  const body = event({
    response: { id: 'resp-1', model: 'scripted', status: 'in_progress' },
    type: 'response.created',
  })
  + event({
    response: {
      id: 'resp-1',
      model: 'scripted',
      output,
      status: 'completed',
    },
    type: 'response.completed',
  })
  return new Response(`${body}data: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  })
}

const startFakeModelServer = () => Bun.serve({
  fetch: async (request) => {
    const body = await request.json() as FakeModelRequest
    if (body.tools === undefined || body.tools.length === 0) {
      return sseResponse([
        {
          content: [
            { text: 'Thanks!', type: 'output_text' },
          ],
          id: 'msg-owner',
          role: 'assistant',
          type: 'message',
        },
      ])
    }
    const last = body.input.at(-1)
    if (last?.type === 'function_call_output' || JSON.stringify(body.input).includes('Thanks!')) {
      return sseResponse([
        {
          content: [
            { text: 'Done.', type: 'output_text' },
          ],
          id: 'msg-her',
          role: 'assistant',
          type: 'message',
        },
      ])
    }
    return sseResponse([
      {
        arguments: JSON.stringify({ text: 'Have a good day.' }),
        call_id: 'send-1',
        id: 'fc-send-1',
        name: 'simchat__send',
        type: 'function_call',
      },
    ])
  },
  port: 0,
})

describe('vieval simulator command', () => {
  it('runs a scenario through the root vieval command with a fake model, ablations and artifacts', async () => {
    const model = startFakeModelServer()
    const { dir, home } = writeSimHome(['sleep'], {
      baseURL: `${model.url.origin}/v1/`,
      model: 'scripted',
    })
    tempDirs.push(dir)
    const reportOut = join(dir, 'reports')
    const scenarioPath = writeScenario(dir, [
      'start = "2026-11-23T08:00"',
      'days = 1',
      '',
      '[owner]',
      'name = "RAVU"',
      'persona = "Short replies."',
      '',
      '[[messages]]',
      'at = "2026-11-23T08:05"',
      'text = "Morning"',
      '',
    ].join('\n'))

    try {
      const proc = Bun.spawn([
        'bun',
        'run',
        'sim',
        '--',
        '--report-out',
        reportOut,
        '--json',
      ], {
        cwd: repoRoot,
        env: {
          ...process.env,
          RAVU_CONFIG_HOME: home.config,
          RAVU_HOME: home.data,
          RAVU_TEST_MODEL_KEY: 'test-key',
          RAVUSIM_MAX_STEPS: '10',
          RAVUSIM_SCENARIO: scenarioPath,
          RAVUSIM_TRIALS: '1',
          RAVUSIM_WITHOUT: 'none,sleep',
        },
        stderr: 'pipe',
        stdout: 'pipe',
      })
      const [stdout, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ])
      expect(await proc.exited, `${stdout}\n${stderr}`).toBe(0)

      const parsed = JSON.parse(stdout) as {
        projects: {
          caseSummary: { passed: number, total: number }
          taskCount: number
        }[]
      }
      expect(parsed.projects[0].taskCount).toBe(2)
      expect(parsed.projects[0].caseSummary).toMatchObject({ passed: 2, total: 2 })

      const eventsFiles: string[] = []
      const artifactsDirs: string[] = []
      const walkDir = (current: string): void => {
        for (const entry of readdirSync(current, { withFileTypes: true })) {
          const full = join(current, entry.name)
          if (entry.isDirectory()) {
            if (entry.name === 'artifacts')
              artifactsDirs.push(full)
            walkDir(full)
          }
          else if (entry.name === 'events.jsonl') {
            eventsFiles.push(full)
          }
        }
      }
      walkDir(reportOut)

      expect(eventsFiles).toHaveLength(1)
      const events = readFileSync(eventsFiles[0], 'utf8')
      expect(events).toContain('"name":"sim.steps"')
      expect(events).toContain('"name":"sim.owner_calls"')
      expect(events).toContain('"name":"sim.messages.owner"')
      expect(events).toContain('"name":"sim.messages.her"')
      expect(events).toContain('"name":"sim.messages.away"')
      expect(events).toContain('"name":"timeline.md"')
      expect(events).toContain('"name":"ravu.db"')
      expect(events).toContain('"value":"none"')
      expect(events).toContain('"value":"sleep"')

      expect(artifactsDirs).toHaveLength(1)
      const files = readdirSync(artifactsDirs[0], { recursive: true }) as string[]
      const timelines = files.filter(file => file.endsWith('/timeline.md') || file === 'timeline.md')
      const dbs = files.filter(file => file.endsWith('/ravu.db') || file === 'ravu.db')
      expect(timelines).toHaveLength(2)
      expect(dbs).toHaveLength(2)
      for (const timelineFile of timelines)
        expect(readFileSync(join(artifactsDirs[0], timelineFile), 'utf8')).toContain('Have a good day.')
    }
    finally {
      await model.stop(true)
    }
  })
})
