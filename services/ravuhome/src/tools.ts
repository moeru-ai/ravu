import type { CallToolResult, McpServer } from '@modelcontextprotocol/server'

import type { RavuhomeClient } from './client'
import type { RavuhomeConfig } from './config'

import { errorMessageFrom } from '@moeru/std/error'
import { errorResult, textResult } from '@ravu/mcp-events'
import { z } from 'zod'

import { ENTITY_ID_RE } from './client'

const failure = (action: string, error: unknown): CallToolResult =>
  errorResult(`the ${action} failed: ${errorMessageFrom(error)}`)

const json = (value: unknown): CallToolResult => textResult(JSON.stringify(value))

export const registerTools = (
  server: McpServer,
  client: RavuhomeClient,
  config: RavuhomeConfig,
  readOnly = false,
): void => {
  server.registerTool('list_entities', {
    description: 'List Home Assistant entities, optionally filtered by domain or by text matching the entity id or friendly name.',
    inputSchema: z.strictObject({
      domain: z.string().optional().describe('Only entities in this domain, such as `light`.'),
      limit: z.number().int().min(1).max(200).default(50),
      query: z.string().optional().describe('Case-insensitive text to match against the entity id or friendly name.'),
    }),
  }, async ({ domain, limit, query }) => {
    try {
      return json(await client.listEntities({
        ...(domain !== undefined && { domain }),
        limit,
        ...(query !== undefined && { query }),
      }))
    }
    catch (error) {
      return failure('entity list', error)
    }
  })

  server.registerTool('get_state', {
    description: 'Read the current state and attributes of one Home Assistant entity.',
    inputSchema: z.strictObject({
      entity_id: z.string().describe('The entity id, such as `light.living_room`.'),
    }),
  }, async ({ entity_id }) => {
    try {
      return json(await client.getState(entity_id))
    }
    catch (error) {
      return failure('state read', error)
    }
  })

  server.registerTool('list_services', {
    description: 'List the Home Assistant services that can be called, optionally within one domain. Blocked domains are never listed.',
    inputSchema: z.strictObject({
      domain: z.string().optional().describe('Only services in this domain, such as `light`.'),
    }),
  }, async ({ domain }) => {
    try {
      return json(await client.listServices(domain))
    }
    catch (error) {
      return failure('service list', error)
    }
  })

  if (!readOnly && !config.readOnly) {
    server.registerTool('call_service', {
      description: 'Call a Home Assistant service, such as turning a light on. Blocked domains are refused.',
      inputSchema: z.strictObject({
        data: z.record(z.string(), z.unknown()).optional().describe('The service data, for example `{ "brightness": 128 }`.'),
        domain: z.string().describe('The service domain, such as `light`.'),
        entity_id: z.string().optional().describe('An entity id to merge into the service data as `entity_id`.'),
        service: z.string().describe('The service name, such as `turn_on`.'),
      }),
    }, async ({ data, domain, entity_id, service }) => {
      try {
        if (entity_id !== undefined && !ENTITY_ID_RE.test(entity_id))
          return errorResult(`'${entity_id}' is not a valid entity id`)
        return json(await client.callService(domain, service, {
          ...data,
          ...(entity_id !== undefined && { entity_id }),
        }))
      }
      catch (error) {
        return failure('service call', error)
      }
    })
  }
}
