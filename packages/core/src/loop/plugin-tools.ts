import type { Tool, ToolCallPart, ToolExecuteOptions, ToolResultPart } from '@xsai/text'

import type { Plugin } from './types'

export const buildTools = (tools: readonly Tool[], plugins: readonly Plugin[]): Tool[] => {
  const owned = new Map<string, { source: string, tool: Tool }>()
  const claim = (tool: Tool, source: string): void => {
    const existing = owned.get(tool.name)
    if (existing !== undefined)
      throw new Error(`The tool '${tool.name}' is declared by both '${existing.source}' and '${source}'.`)
    owned.set(tool.name, { source, tool })
  }
  for (const tool of tools)
    claim(tool, 'the host')
  for (const plugin of plugins) {
    for (const tool of plugin.tools?.() ?? [])
      claim(tool, plugin.name)
  }
  return [
    ...owned.values(),
  ].map(({ tool }) => tool).toSorted((left, right) => left.name.localeCompare(right.name))
}

export const applyPreToolCallHooks = async (
  plugins: readonly Plugin[],
  call: ToolCallPart,
  options: ToolExecuteOptions,
): Promise<ToolCallPart | ToolResultPart> => {
  let current = call
  for (const plugin of plugins) {
    const prepared = await plugin.preToolCall?.(current, options)
    if (prepared?.type === 'tool-result')
      return prepared
    current = prepared ?? current
  }
  return current
}

export const applyPostToolCallHooks = async (
  plugins: readonly Plugin[],
  result: ToolResultPart,
  options: ToolExecuteOptions,
): Promise<ToolResultPart> => {
  let current = result
  for (const plugin of plugins)
    current = await plugin.postToolCall?.(current, options) ?? current
  return current
}
