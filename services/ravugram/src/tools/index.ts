import type { McpServer } from '@modelcontextprotocol/server'

import type { ToolContext } from './context'

import { registerBoundaries } from './boundaries'
import { registerCall } from './call'
import { registerErase } from './erase'
import { registerScenes } from './scenes'
import { registerSearch } from './search'
import { registerSpeech } from './speech'
import { registerStickers } from './stickers'
import { registerView } from './view'

export const registerTools = (server: McpServer, context: ToolContext, readOnly = false): void => {
  registerScenes(server, context)
  registerSearch(server, context)
  registerStickers(server, context, readOnly)
  registerBoundaries(server, context, readOnly)
  registerView(server, context)
  if (!readOnly) {
    registerSpeech(server, context)
    registerCall(server, context)
    registerErase(server, context)
  }
}
