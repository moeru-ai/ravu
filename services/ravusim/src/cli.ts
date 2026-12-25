#!/usr/bin/env bun
/* eslint-disable @masknet/no-top-level -- this file is a program */
import process from 'node:process'

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std/error'
import { resolveRavuHome } from '@ravu/ravu/internal'

import { runSim } from './run'

const main = async (): Promise<number> => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: process.argv.slice(2),
    options: {
      'max-steps': { default: '300', type: 'string' },
      'out': { type: 'string' },
      'summary': { type: 'string' },
      'without': { default: [], multiple: true, type: 'string' },
    },
  })
  const scenarioPath = positionals.at(0)
  if (scenarioPath === undefined)
    throw new Error('Give a scenario file.')
  const maxSteps = Number.parseInt(values['max-steps'], 10)
  if (!Number.isFinite(maxSteps) || maxSteps <= 0)
    throw new Error(`Invalid --max-steps '${values['max-steps']}'.`)

  const controller = new AbortController()
  const abort = (): void => controller.abort()
  process.once('SIGINT', abort)
  process.once('SIGTERM', abort)
  try {
    const result = await runSim({
      home: resolveRavuHome(),
      maxSteps,
      ...(values.out !== undefined && { out: values.out }),
      scenarioPath,
      signal: controller.signal,
      without: values.without,
      write: text => process.stdout.write(text),
    })
    if (values.summary !== undefined) {
      mkdirSync(dirname(values.summary), { recursive: true })
      writeFileSync(values.summary, `${JSON.stringify(result, null, 2)}\n`)
    }
    return 0
  }
  finally {
    process.off('SIGINT', abort)
    process.off('SIGTERM', abort)
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main()
  }
  catch (error) {
    process.stderr.write(`${errorMessageFrom(error)}\n`)
    process.exitCode = 1
  }
}
