import { readdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const characters = join(import.meta.dirname, '../characters')
const output = join(import.meta.dirname, '../src/character/presets.generated.ts')

const filesIn = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile())
  .map(entry => relative(dir, join(entry.parentPath, entry.name)))
  .toSorted((left, right) => left.localeCompare(right))

const imports: string[] = []
const entries: string[] = []

for (const code of readdirSync(characters).toSorted((left, right) => left.localeCompare(right))) {
  const files = filesIn(join(characters, code)).map((file, index) => {
    const name = `${code}File${index}`
    imports.push(`import ${name} from '${relative(join(output, '..'), join(characters, code, file))}' with { type: 'text' }`)
    return `      '${file}': ${name},`
  })
  entries.push([
    '  {',
    `    code: '${code}',`,
    '    files: {',
    ...files,
    '    },',
    '  },',
  ].join('\n'))
}

writeFileSync(output, `${imports.join('\n')}

export interface Preset {
  code: string
  files: Record<string, string>
}

export const presets: Preset[] = [
${entries.join('\n')}
]
`)
