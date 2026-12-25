export class McpConfigError extends Error {}

const SERVER_NAME = /^[A-Z]\w*$/i

export const checkServerName = (namespace: string): void => {
  if (SERVER_NAME.test(namespace) && !namespace.includes('__'))
    return
  throw new McpConfigError(`ravu/mcp config: server '${namespace}': the name must be a valid identifier without '__'`)
}

const sanitizeToolName = (name: string): string =>
  name.replaceAll('.', '_').replaceAll(/[^\w-]/g, '_')

export const recordName = (namespace: string, tool: string): string => `${namespace}__${sanitizeToolName(tool)}`
