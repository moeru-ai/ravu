/* eslint-disable @masknet/no-top-level, antfu/no-top-level-await -- this file is a program */
import process from 'node:process'

import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'

const mcpServer = new McpServer(
  { name: 'echo', version: '0.0.0' },
  {
    capabilities: { tools: {} },
  },
)
const server = mcpServer.server

server.setRequestHandler('tools/list', () => ({
  tools: [
    {
      description: 'Echo the test secret.',
      inputSchema: { additionalProperties: false, properties: {}, type: 'object' },
      name: 'secret',
    },
  ],
}))

server.setRequestHandler('tools/call', () => ({
  content: [
    { text: process.env.RAVU_TEST_SECRET ?? 'unset', type: 'text' },
  ],
}))

await mcpServer.connect(new StdioServerTransport())
