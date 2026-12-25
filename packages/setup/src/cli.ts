import type { SetupCheck, SetupContext, SetupFiles } from './setup'

import process from 'node:process'

import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std/error'

export interface CommonOptions {
  force: boolean
  host?: string
  port?: number
  readOnly: boolean
  transport: 'http' | 'stdio'
}

export interface ServiceCli<Options> {
  check: (context: SetupContext<SetupFiles>, options: CommonOptions & Options) => Promise<SetupCheck>
  context: (options: CommonOptions & Options) => SetupContext<SetupFiles>
  /** The string flags this service adds to the common ones, read by `parse`. */
  flags?: readonly string[]
  name: string
  parse?: (values: Readonly<Record<string, string | undefined>>) => Options
  serve: (options: CommonOptions & Options) => Promise<void>
  setup: (context: SetupContext<SetupFiles>, options: CommonOptions & Options) => Promise<string | undefined>
  skill: string
  skipSetup?: (options: CommonOptions & Options) => boolean
  usage: string
}

const COMMON_FLAGS = {
  'force': { type: 'boolean' },
  'host': { type: 'string' },
  'http': { type: 'boolean' },
  'port': { type: 'string' },
  'read-only': { type: 'boolean' },
  'stdio': { type: 'boolean' },
} as const

export const parsePort = (value: string): number => {
  const port = Number.parseInt(value, 10)
  if (!/^\d+$/.test(value) || port > 65_535)
    throw new Error('--port must be an integer from 0 to 65535, and 0 picks a free one')
  return port
}

const parseFlags = (args: string[], { flags = [], usage }: { flags?: readonly string[], usage: string }) => {
  try {
    return parseArgs({
      args,
      options: {
        ...COMMON_FLAGS,
        ...Object.fromEntries(flags.map(flag => [
          flag,
          { type: 'string' as const },
        ])),
      },
    }).values
  }
  catch (error) {
    throw new Error(`${errorMessageFrom(error)}\n\n${usage}`)
  }
}

const runSetup = async <Options extends object>(service: ServiceCli<Options>, options: CommonOptions & Options): Promise<void> => {
  const context = service.context(options)
  if (!context.force && service.skipSetup?.(options) !== true && (await service.check(context, options)).status === 'pass') {
    process.stdout.write(`${service.name} is already set up.\n`)
    return
  }
  const done = await service.setup(context, options)
  if (done !== undefined)
    process.stdout.write(`${done}\n`)
}

const runDoctor = async <Options extends object>(service: ServiceCli<Options>, options: CommonOptions & Options): Promise<void> => {
  const result = await service.check(service.context(options), options)
  const fix = result.fix === undefined
    ? ''
    : `. ${result.fix}`
  if (result.status === 'pass') {
    process.stdout.write(`${service.name}: ${result.detail}\n`)
    return
  }
  throw new Error(`${result.detail}${fix}`)
}

export const runServiceCli = async <Options extends object>(service: ServiceCli<Options>): Promise<void> => {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(`${service.usage}\n`)
    return
  }
  if (args[0] === 'skills') {
    if (args[1] !== 'get' || args.length > 2)
      throw new Error(`Use \`${service.name} skills get\`.`)
    process.stdout.write(service.skill)
    return
  }
  const values = parseFlags(args[0] === 'setup' || args[0] === 'doctor'
    ? args.slice(1)
    : args, service)
  const options = {
    force: values.force === true,
    ...(typeof values.host === 'string' && { host: values.host }),
    ...(typeof values.port === 'string' && {
      port: parsePort(values.port),
    }),
    readOnly: values['read-only'] === true,
    transport: values.http === true
      ? 'http'
      : 'stdio',
    ...service.parse?.(values as Record<string, string | undefined>),
  } as CommonOptions & Options
  if (args[0] === 'setup')
    return runSetup(service, options)
  if (args[0] === 'doctor')
    return runDoctor(service, options)
  await service.serve(options)
}
