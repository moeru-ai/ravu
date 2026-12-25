/* eslint-disable @masknet/no-top-level -- vieval registers tasks at module load */
import process from 'node:process'

import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

import { defineMetric, describeTask } from 'vieval'

interface DriverSummary {
  awayMessages: number
  directory: string
  ended: 'end' | 'signal' | 'steps'
  herMessages: number
  ownerCalls: number
  ownerMessages: number
  realMs: number
  steps: number
  timeline: string
}

const packageRoot = resolve(import.meta.dirname, '..')
const driverEntry = join(packageRoot, 'src', 'cli.ts')
const scenariosDir = join(packageRoot, 'scenarios')

const resolveScenarioPaths = (): string[] => {
  const configured = (process.env.RAVUSIM_SCENARIO ?? '')
    .split(',')
    .map(item => item.trim())
    .filter(item => item !== '')
  if (configured.length > 0)
    return configured.map(item => resolve(item))
  if (!existsSync(scenariosDir))
    return []
  return readdirSync(scenariosDir)
    .filter(name => name.endsWith('.toml'))
    .sort((left, right) => left.localeCompare(right))
    .map(name => join(scenariosDir, name))
}

const bunBinary = Object.hasOwn(process.versions, 'bun')
  ? process.execPath
  : (process.env.BUN ?? 'bun')

const runDriver = async (args: string[], signal: AbortSignal): Promise<void> => new Promise((resolvePromise, rejectPromise) => {
  const child = spawn(bunBinary, [driverEntry, ...args], {
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout?.on('data', (chunk: string | Uint8Array) => {
    stdout += String(chunk)
  })
  child.stderr?.on('data', (chunk: string | Uint8Array) => {
    stderr += String(chunk)
  })
  const onAbort = (): void => {
    child.kill('SIGTERM')
  }
  signal.addEventListener('abort', onAbort, { once: true })
  child.once('error', (error) => {
    signal.removeEventListener('abort', onAbort)
    rejectPromise(error)
  })
  child.once('close', (code) => {
    signal.removeEventListener('abort', onAbort)
    if (code === 0) {
      resolvePromise()
      return
    }
    const output = [
      stderr.trim(),
      stdout.trim(),
    ].filter(Boolean).join('\n')
    const suffix = output === ''
      ? ''
      : `:\n${output}`
    rejectPromise(new Error(`ravusim driver failed (exit ${code ?? 'null'})${suffix}`))
  })
})

const stepsMetric = defineMetric('sim.steps', {
  better: 'lower',
  label: 'Her model steps',
  unit: 'steps',
})
const ownerCallsMetric = defineMetric('sim.owner_calls', {
  better: 'lower',
  label: 'Owner model calls',
  unit: 'calls',
})
const ownerMessagesMetric = defineMetric('sim.messages.owner', {
  label: 'Owner messages',
  unit: 'messages',
})
const herMessagesMetric = defineMetric('sim.messages.her', {
  label: 'Her messages',
  unit: 'messages',
})
const awayMessagesMetric = defineMetric('sim.messages.away', {
  label: 'Her messages while away',
  unit: 'messages',
})
const realMsMetric = defineMetric('sim.real_ms', {
  better: 'lower',
  label: 'Real duration',
  unit: 'ms',
})

const trials = Math.max(1, Number.parseInt(process.env.RAVUSIM_TRIALS ?? '1', 10) || 1)
const maxSteps = Math.max(1, Number.parseInt(process.env.RAVUSIM_MAX_STEPS ?? '300', 10) || 300)

for (const scenarioPath of resolveScenarioPaths()) {
  const scenarioName = basename(scenarioPath, '.toml')
  describeTask(scenarioName, ({ caseOf }) => {
    for (let trial = 1; trial <= trials; trial++) {
      caseOf(`trial ${trial}`, async ({ artifactsDirectory, recordArtifact, recordMetric, signal, task }) => {
        const withoutValue = String(task.matrix.run.without ?? 'none')
        const without = withoutValue === 'none'
          ? []
          : withoutValue.split('+').map(part => part.trim()).filter(part => part !== '')
        const runDir = join(artifactsDirectory, 'run')
        const summaryPath = join(artifactsDirectory, 'summary.json')

        await runDriver([
          scenarioPath,
          '--out',
          runDir,
          '--max-steps',
          String(maxSteps),
          '--summary',
          summaryPath,
          ...without.flatMap(name => ['--without', name]),
        ], signal)

        const summary = JSON.parse(readFileSync(summaryPath, 'utf8')) as DriverSummary
        await recordArtifact('timeline.md', {
          contentType: 'text/markdown',
          path: summary.timeline,
        })
        await recordArtifact('ravu.db', {
          contentType: 'application/vnd.sqlite3',
          path: join(summary.directory, 'data', 'ravu.db'),
        })

        recordMetric('sim.scenario', scenarioName)
        recordMetric('sim.without', withoutValue)
        recordMetric('sim.ended', summary.ended)
        recordMetric(stepsMetric, summary.steps)
        recordMetric(ownerCallsMetric, summary.ownerCalls)
        recordMetric(ownerMessagesMetric, summary.ownerMessages)
        recordMetric(herMessagesMetric, summary.herMessages)
        recordMetric(awayMessagesMetric, summary.awayMessages)
        recordMetric(realMsMetric, summary.realMs)
      })
    }
  }, { timeout: 3_600_000 })
}
