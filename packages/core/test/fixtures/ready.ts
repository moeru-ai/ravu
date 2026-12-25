import type { Subprocess } from 'bun'

export const waitForReady = async (host: Subprocess<'pipe', 'pipe', 'pipe'>, diagnostics: string[]): Promise<void> => {
  const decoder = new TextDecoder()
  const reader = host.stdout.getReader()
  let said = ''
  while (!said.includes('ready')) {
    const { done, value } = await reader.read()
    if (done)
      throw new Error(`the host stopped before it said ready: ${diagnostics.join('')}`)
    said += decoder.decode(value, { stream: true })
  }
  reader.releaseLock()
}
