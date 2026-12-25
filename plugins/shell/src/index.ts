import type { PluginModule, Ravu } from '@ravu/core'
import type { NewEntry } from '@ravu/journal'
import type { ToolResultPartContent } from '@xsai/text'

import type { Shell, ShellBackend } from './backend'
import type { FileContent } from './files'
import type { SessionEnd, SessionRead } from './sessions'

import { realpathSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, resolve, sep } from 'node:path'

import { errorMessageFrom } from '@moeru/std/error'
import { attachmentRef, attachmentsDirectory, createAttachmentStore } from '@ravu/core'
import { tool } from '@xsai/text'
import { z } from 'zod'

import { BACKENDS, shellBackendKey } from './backend'
import { fileContent, readFileContent } from './files'
import { hardlineRefusal } from './hardline'
import { createIdleTimer } from './idle'
import { createSessions, sessionEndText } from './sessions'

export type { Shell, ShellBackend } from './backend'
export { shellBackendKey, shellKey } from './backend'
export { computerUse } from './computer-use'

const optionsSchema = z.strictObject({
  backend: z.enum(BACKENDS).default('local'),
  secrets: z.array(z.string()).default([]),
})

const MIN_YIELD_MS = 250
const MAX_YIELD_MS = 30_000
const BYTES_PER_TOKEN = 4

const maxOutputTokensSchema = z.number().int().positive().optional().describe('The most output to return, in tokens. Defaults to 10000. Longer output keeps its start and its end.')

export const execCommandInputSchema = z.strictObject({
  cmd: z.string().min(1).describe('The command to run.'),
  max_output_tokens: maxOutputTokensSchema,
  stdin: z.string().optional().describe('Text to write to the command\'s standard input, which then closes. Use it for a script to `python3 -` or for the contents of a file, instead of a heredoc.'),
  tty: z.boolean().optional().describe('Run under a pseudo-terminal, for interactive programs.'),
  workdir: z.string().optional().describe('The working directory. Defaults to your workspace.'),
  yield_time_ms: z.number().int().nonnegative().optional().describe('How long to wait before returning the output so far, from 250 to 30000. Defaults to 10000.'),
})

export const writeStdinInputSchema = z.strictObject({
  input: z.string().optional().describe('The input to write. Empty or absent only reads.'),
  max_output_tokens: maxOutputTokensSchema,
  session_id: z.string().min(1).describe('The session id returned by exec_command.'),
  yield_time_ms: z.number().int().nonnegative().optional().describe('How long to wait before returning the new output, from 250 to 30000. Defaults to 250 after input and 5000 for a read.'),
})

const viewImageInputSchema = z.strictObject({
  path: z.string().min(1).describe('The file path, relative to your workspace or absolute.'),
})

const yieldOf = (ms: number): number => Math.min(MAX_YIELD_MS, Math.max(MIN_YIELD_MS, ms))

const isContinuation = (byte: number | undefined): boolean => byte !== undefined && (byte & 0xC0) === 0x80

const headAndTail = (text: string, maxTokens = 10_000): string => {
  const bytes = new TextEncoder().encode(text)
  const limit = maxTokens * BYTES_PER_TOKEN
  if (bytes.length <= limit)
    return text
  let headEnd = Math.floor(limit / 2)
  while (isContinuation(bytes[headEnd]))
    headEnd -= 1
  let tailStart = bytes.length - (limit - Math.floor(limit / 2))
  while (isContinuation(bytes[tailStart]))
    tailStart += 1
  const decoder = new TextDecoder()
  return `${decoder.decode(bytes.subarray(0, headEnd))}\n[${tailStart - headEnd} bytes omitted]\n${decoder.decode(bytes.subarray(tailStart))}`
}

const formatRead = (id: string, read: SessionRead, maxTokens: number | undefined): string => {
  const output = headAndTail(read.output, maxTokens)
  const body = output !== '' && !output.endsWith('\n')
    ? `${output}\n`
    : output
  const status = read.exitCode === undefined
    ? `[running; session id: ${id}]`
    : `[exit code: ${read.exitCode}]`
  return `${body}${status}`
}

export interface ShellOptions {
  attachments: string
  backend: ShellBackend
  secrets: readonly string[]
  workspace: string
}

export const shell = ({ attachments, backend, secrets, workspace }: ShellOptions): Shell => {
  const redact = (text: string): string => secrets
    .filter(secret => secret !== '')
    .reduce((redacted, secret) => redacted.replaceAll(secret, '[redacted]'), text)
  const store = createAttachmentStore(attachments)
  const attachmentsRoot = realpathSync(attachments)
  const viewable = [
    realpathSync(workspace),
    attachmentsRoot,
    realpathSync(tmpdir()),
  ]
  let commit: Ravu['commit'] | undefined

  const recordSessionEnd = (sessionEnd: SessionEnd): void => {
    const entry: NewEntry = {
      data: {
        data: {
          exitCode: sessionEnd.exitCode,
          sessionId: sessionEnd.sessionId,
        },
        text: redact(sessionEndText(sessionEnd)),
      },
      kind: 'event',
    }
    void commit?.([entry]).catch((error: unknown) => console.warn('[ravu/shell] could not record a session end:', errorMessageFrom(error)))
  }
  const sessions = createSessions(recordSessionEnd)

  const inside = (root: string, path: string): boolean => path === root || path.startsWith(`${root}${sep}`)

  const attachmentAt = async (path: string): Promise<string | undefined> => {
    const absolute = await realpath(path).catch(() => undefined)
    return absolute !== undefined && inside(attachmentsRoot, absolute)
      ? absolute
      : undefined
  }

  const read = async (path: string): Promise<{ content: FileContent, name: string }> => {
    const { readFile } = backend
    if (readFile === undefined) {
      const absolute = await realpath(path)
      if (!viewable.some(root => inside(root, absolute)))
        throw new Error('it is outside her workspace, the attachments and the temporary directory')
      return {
        content: await readFileContent(absolute),
        name: basename(absolute),
      }
    }
    const local = await attachmentAt(path)
    if (local !== undefined) {
      return {
        content: await readFileContent(local),
        name: basename(local),
      }
    }
    return {
      content: fileContent(await readFile(path), basename(path)),
      name: basename(path),
    }
  }

  const cleanUp = (): void => {
    void Promise.resolve(backend.cleanup?.()).catch((error: unknown) => console.warn('[ravu/shell] could not clean up her shell:', errorMessageFrom(error)))
  }
  const idle = createIdleTimer(() => {
    if (sessions.running()) {
      idle.used()
      return
    }
    cleanUp()
  })

  const refuse = (text: string): void => {
    if (backend.contained)
      return
    const refusal = hardlineRefusal(text)
    if (refusal !== undefined)
      throw new Error(refusal)
  }

  const runCommand = async (cmd: string, { stdin, tty, workdir, yield_time_ms }: { stdin?: string, tty?: boolean, workdir?: string, yield_time_ms?: number } = {}): Promise<{ id: string, read: SessionRead }> => {
    refuse(cmd)
    if (stdin !== undefined) {
      if (tty === true)
        throw new Error('stdin closes the input, so it cannot go with tty. Send the input with write_stdin.')
      refuse(stdin)
    }

    await backend.beforeCommand?.()
    const session = await sessions.start({
      backend,
      command: cmd,
      cwd: resolve(workspace, workdir ?? '.'),
      tty: tty === true,
    })
    if (stdin !== undefined)
      await session.close(stdin)
    const read = await session.read(yieldOf(yield_time_ms ?? 10_000), true)
    if (read.exitCode !== undefined)
      sessions.finish(session.id)
    idle.used()
    return { id: session.id, read }
  }

  const execCommand = tool({
    description: 'Run a command in a shell in your workspace. Returns its output and exit code, or a session id if it is still running.',
    execute: async ({ cmd, max_output_tokens, stdin, tty, workdir, yield_time_ms }) => {
      const { id, read } = await runCommand(cmd, { stdin, tty, workdir, yield_time_ms })
      return formatRead(id, read, max_output_tokens)
    },
    inputSchema: execCommandInputSchema,
    name: 'exec_command',
  })

  const writeStdin = tool({
    description: 'Write to a running session and return the new output. Empty input only reads. An ended session returns its exit code.',
    execute: async ({ input, max_output_tokens, session_id, yield_time_ms }) => {
      const session = sessions.get(session_id)
      if (session === undefined)
        throw new Error(`No running session ${session_id}.`)

      refuse(input ?? '')

      await session.write(input ?? '')
      const read = await session.read(yieldOf(yield_time_ms ?? (input === undefined || input === ''
        ? 5000
        : 250)))
      if (read.exitCode !== undefined)
        sessions.finish(session.id)
      idle.used()
      return formatRead(session.id, read, max_output_tokens)
    },
    inputSchema: writeStdinInputSchema,
    name: 'write_stdin',
  })

  const viewImage = tool({
    description: 'Return a file as content: an image as image content, any other file as an embedded resource. The result gives the file an attachment id; to send the file to a chat, send `attachment:<id>` alone as one bubble.',
    execute: async ({ path }): Promise<ToolResultPartContent[]> => {
      try {
        const file = await read(resolve(workspace, path))
        const attachment = store.put(file.content.data, file.content.mimeType)
        if (file.content.mimeType.startsWith('image/')) {
          return [
            {
              text: attachmentRef(attachment.id),
              type: 'text',
            },
            {
              data: attachmentRef(attachment.id),
              type: 'image',
            },
          ]
        }
        return [
          {
            text: `[attachment ${attachment.id}: ${file.name}, ${attachment.mimeType}, ${attachment.size}]`,
            type: 'text',
          },
        ]
      }
      catch (error) {
        throw new Error(`Cannot view ${path}: ${errorMessageFrom(error)}`)
      }
    },
    inputSchema: viewImageInputSchema,
    name: 'view_image',
  })

  return {
    name: 'ravu/shell',
    run: async command => (await runCommand(command)).read.output,
    setup: async (ravu) => {
      commit = ravu.commit
      return async () => {
        idle.done()
        sessions.stopAll()
        await backend.cleanup?.()
      }
    },
    tools: () => [
      execCommand,
      writeStdin,
      viewImage,
    ],
  }
}

const shellModule: PluginModule = ({ keys, options, provide }) => {
  const parsed = optionsSchema.parse(options ?? {})
  provide('@ravu/plugin-shell', {
    build: ({ dependsOn }) => {
      const { workspace } = dependsOn.settings
      if (workspace === undefined)
        throw new Error('Her shell needs a workspace.')
      return shell({
        attachments: attachmentsDirectory(dependsOn.settings.home),
        backend: dependsOn.backend,
        secrets: parsed.secrets,
        workspace,
      })
    },
    dependsOn: {
      backend: shellBackendKey(parsed.backend),
      settings: keys.settings,
    },
  })
}

export default shellModule
