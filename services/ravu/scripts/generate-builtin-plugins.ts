import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'

interface PackageJson {
  name: string
  ravu?: {
    command?: unknown
    name?: unknown
    plugin?: unknown
    setup?: unknown
    skills?: unknown
    status?: unknown
  }
}

interface PluginEntry {
  command?: string
  dir: string
  manifest: PackageJson['ravu'] & Record<string, unknown>
  name: string
  packageName: string
  plugin?: string
  setup?: string
  skills: string[]
  status?: string
}

const root = resolve(import.meta.dirname, '../../..')
const output = join(import.meta.dirname, '../src/plugins/builtin-plugins.generated.ts')

const identifier = (value: string): string => {
  const parts = value.replace(/^@/, '').split(/[^a-z0-9]+/i).filter(Boolean)
  return parts.map((part, index) => index === 0
    ? part.toLowerCase()
    : part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()).join('')
}

const packages = ['plugins', 'services'].flatMap(area => readdirSync(join(root, area), { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => join(root, area, entry.name))
  .filter(dir => existsSync(join(dir, 'package.json'))))

const entries = packages.flatMap((dir): PluginEntry[] => {
  const packageJson = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as PackageJson
  if (packageJson.ravu === undefined)
    return []
  const manifest = packageJson.ravu as PackageJson['ravu'] & Record<string, unknown>
  const defaultName = basename(dir).replace(/^plugin-/, '')
  return [
    {
      command: typeof manifest.command === 'string'
        ? manifest.command
        : undefined,
      dir,
      manifest,
      name: typeof manifest.name === 'string'
        ? manifest.name
        : defaultName,
      packageName: packageJson.name,
      plugin: typeof manifest.plugin === 'string'
        ? manifest.plugin
        : undefined,
      setup: typeof manifest.setup === 'string'
        ? manifest.setup
        : undefined,
      skills: Array.isArray(manifest.skills)
        ? manifest.skills.filter((skill): skill is string => typeof skill === 'string')
        : [],
      status: typeof manifest.status === 'string'
        ? manifest.status
        : undefined,
    },
  ]
}).sort((left, right) => left.name.localeCompare(right.name))

const imports: string[] = [
  'import type { PluginModule } from \'@ravu/core\'',
  'import type { SetupModule } from \'@ravu/setup\'',
  '',
  'import type { PluginCommand, PluginStatus } from \'./plugins\'',
  '',
]
const entriesSource: string[] = []

for (const entry of entries) {
  const prefix = identifier(entry.packageName)
  imports.push(`import ${prefix}Package from '${entry.packageName}/package.json' with { type: 'json' }`)
  if (entry.plugin !== undefined)
    imports.push(`import ${prefix}Module from '${entry.packageName}'`)
  const skillFiles = entry.skills.map(skill => readdirSync(join(entry.dir, skill), { recursive: true, withFileTypes: true })
    .filter(file => file.isFile())
    .map(file => relative(join(entry.dir, skill), join(file.parentPath, file.name)))
    .toSorted((left, right) => left.localeCompare(right)))
  const skillSources = entry.skills.map((skill, index) => skillFiles[index].map((file, fileIndex) => {
    if (!file.endsWith('.md'))
      return JSON.stringify(readFileSync(join(entry.dir, skill, file), 'utf8'))
    const name = `${prefix}Skill${index}File${fileIndex}`
    imports.push(`import ${name} from '${entry.packageName}/${skill}/${file}' with { type: 'text' }`)
    return name
  }))
  const lines = [
    '  {',
    ...(entry.command === undefined
      ? []
      : [`    command: async () => import('${relative(dirname(output), join(entry.dir, entry.command))}'),`]),
    `    manifest: { description: ${prefix}Package.description, ...${prefix}Package.ravu } as Record<string, unknown>,`,
    ...(entry.plugin === undefined
      ? []
      : [`    module: ${prefix}Module as PluginModule,`]),
    `    name: '${entry.name}',`,
    ...(entry.setup === undefined
      ? []
      : [`    setup: async () => import('${relative(dirname(output), join(entry.dir, entry.setup))}') as Promise<SetupModule>,`]),
    ...(entry.status === undefined
      ? []
      : [`    status: async () => import('${relative(dirname(output), join(entry.dir, entry.status))}') as Promise<PluginStatus>,`]),
    ...(entry.skills.length === 0
      ? []
      : [
          '    skills: {',
          ...entry.skills.flatMap((skill, index) => [
            `      '${skill}': {`,
            ...skillFiles[index].map((file, fileIndex) => `        '${file}': ${skillSources[index][fileIndex]},`),
            '      },',
          ]),
          '    },',
        ]),
    '  },',
  ]
  entriesSource.push(lines.join('\n'))
}

const source = `${imports.join('\n')}

export interface BuiltInPlugin {
  command?: () => Promise<PluginCommand>
  manifest: Record<string, unknown>
  module?: PluginModule
  name: string
  setup?: () => Promise<SetupModule>
  skills?: Record<string, Record<string, string>>
  status?: () => Promise<PluginStatus>
}

export const builtInPlugins: BuiltInPlugin[] = [
${entriesSource.join('\n')}
]
`

writeFileSync(output, source)
