import type { Skill as McpSkillEntry, SkillFile } from '@modelcontextprotocol/client/ext/skills'
import type { ExecutableTool, ToolResultPartContent } from '@xsai/text'

import type { Capability } from './connect'
import type { ContentContext } from './content'

import { Buffer } from 'node:buffer'

import { SkillVerificationError } from '@modelcontextprotocol/client/ext/skills'
import { tool } from '@xsai/text'
import { z } from 'zod'

import { resourceParts } from './content'

interface Page<T> {
  items: T[]
  nextCursor?: string
}

const listInputSchema = (what: string, tool: string) => z.strictObject({
  cursor: z.string().optional().describe(`Opaque cursor from a previous ${tool} call; omit for the first page.`),
  server: z.string().optional().describe(`MCP server name. Omit to list ${what} from every configured server.`),
})

const readInputSchema = z.strictObject({
  server: z.string().describe('MCP server name exactly as configured. Must match the \'server\' field returned by list_mcp_resources or named in a skill\'s (mcp: <server> <uri>) entry.'),
  uri: z.string().describe('Resource URI to read. Must be a URI returned by list_mcp_resources, a listed MCP skill\'s SKILL.md URI, or a supporting file URI within that skill.'),
})

const skillOf = (skills: readonly McpSkillEntry[], uri: string): McpSkillEntry | undefined =>
  skills
    .filter(entry => uri.startsWith(entry.uri.slice(0, -'SKILL.md'.length)))
    .toSorted((left, right) => right.uri.length - left.uri.length)[0]

const skillParts = (content: ContentContext, file: SkillFile): ToolResultPartContent[] =>
  resourceParts(content, [
    file.text === undefined
      ? {
          blob: Buffer.from(file.bytes).toString('base64'),
          ...(file.mimeType !== undefined && { mimeType: file.mimeType }),
          uri: file.uri,
        }
      : {
          ...(file.mimeType !== undefined && { mimeType: file.mimeType }),
          text: file.text,
          uri: file.uri,
        },
  ])

const readSkill = async (capability: Capability, entry: McpSkillEntry, uri: string, timeout?: number): Promise<ToolResultPartContent[]> => {
  const options = timeout === undefined
    ? undefined
    : { timeout }
  try {
    return skillParts(capability.content, await capability.skillsClient.read(entry, uri, options))
  }
  catch (error) {
    if (!(error instanceof SkillVerificationError))
      throw error
    const { skill: refreshed } = await capability.skillsClient.get(entry.uri, options)
    const index = capability.skills.indexOf(entry)
    if (index !== -1)
      capability.skills[index] = refreshed
    return skillParts(capability.content, await capability.skillsClient.read(refreshed, uri, options))
  }
}

export const resourceTools = (capabilities: () => readonly Capability[], timeout?: number): ExecutableTool[] => {
  const serving = (): Capability[] => capabilities().filter(capability =>
    !capability.down && capability.client.getServerCapabilities()?.resources !== undefined)

  const named = (server: string): Capability => {
    const capability = capabilities().find(candidate => candidate.namespace === server)
    if (capability === undefined)
      throw new Error(`There is no MCP server '${server}'.`)
    if (capability.down)
      throw new Error(`${server} is unavailable.`)
    return capability
  }

  const listTool = <T extends object>(name: string, what: string, description: string, page: (capability: Capability, cursor: string | undefined) => Promise<Page<T>>) => tool({
    description,
    execute: async ({ cursor, server }) => {
      if (server !== undefined) {
        const { items, nextCursor } = await page(named(server), cursor)
        return JSON.stringify({
          nextCursor,
          [what]: items.map(item => ({ server, ...item })),
        })
      }
      const all = await Promise.all(serving().map(async (capability) => {
        const items: T[] = []
        let next: string | undefined
        do {
          const result = await page(capability, next)
          items.push(...result.items)
          next = result.nextCursor
        } while (next !== undefined)
        return items.map(item => ({ server: capability.namespace, ...item }))
      }))
      return JSON.stringify({
        [what]: all.flat(),
      })
    },
    inputSchema: listInputSchema(what === 'resources'
      ? 'resources'
      : 'resource templates', name),
    name,
  })

  return [
    listTool('list_mcp_resources', 'resources', 'Lists resources provided by MCP servers. Resources allow servers to share data that provides context to language models, such as files, database schemas, or application-specific information. Prefer resources over web search when possible.', async (capability, cursor) => {
      const result = await capability.client.listResources(cursor === undefined
        ? undefined
        : { cursor }, { timeout })
      return { items: result.resources, nextCursor: result.nextCursor }
    }),
    listTool('list_mcp_resource_templates', 'resourceTemplates', 'Lists resource templates provided by MCP servers. Parameterized resource templates allow servers to share data that takes parameters and provides context to language models, such as files, database schemas, or application-specific information. Prefer resource templates over web search when possible.', async (capability, cursor) => {
      const result = await capability.client.listResourceTemplates(cursor === undefined
        ? undefined
        : { cursor }, { timeout })
      return { items: result.resourceTemplates, nextCursor: result.nextCursor }
    }),
    tool({
      description: 'Read a specific resource or MCP skill file (SKILL.md or a supporting file, listed as (mcp: <server> <uri>) in the skills catalog) from an MCP server given the server name and resource URI.',
      execute: async ({ server, uri }) => {
        const capability = named(server)
        const skill = skillOf(capability.skills, uri)
        if (skill !== undefined)
          return readSkill(capability, skill, uri, timeout)
        const result = await capability.client.readResource({ uri }, { timeout })
        return resourceParts(capability.content, result.contents)
      },
      inputSchema: readInputSchema,
      name: 'read_mcp_resource',
    }),
  ]
}
