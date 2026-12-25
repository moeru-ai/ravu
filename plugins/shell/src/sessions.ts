import type { ShellBackend } from './backend'

import { existsSync } from 'node:fs'

import { errorMessageFrom } from '@moeru/std/error'

export interface Session {
  close: (input: string) => Promise<void>
  ended: () => boolean
  id: string
  kill: () => void
  read: (yieldMs: number, watch?: boolean) => Promise<SessionRead>
  write: (input: string) => Promise<void>
}

export interface SessionEnd {
  command: string
  exitCode: number
  output: string
  sessionId: string
}

export interface SessionRead {
  exitCode?: number
  output: string
}

const OUTPUT_TAIL_LIMIT = 2000

export const sessionEndText = ({ command, exitCode, output, sessionId }: SessionEnd): string => {
  const tail = Array.from(output).slice(-OUTPUT_TAIL_LIMIT).join('')
  const line = `[session ended] session=${sessionId} exit=${exitCode}: ${command}`
  return tail === ''
    ? line
    : `${line}\n${tail}`
}

interface StartSessionOptions {
  backend: ShellBackend
  command: string
  cwd: string
  tty: boolean
}

const MAX_BUFFERED_OUTPUT = 1_000_000
const TRAILING_OUTPUT_GRACE_MS = 100

export const startSession = async (options: StartSessionOptions, onEnd: (sessionEnd: SessionEnd) => void): Promise<Session> => {
  if (!existsSync(options.cwd))
    throw new Error(`${options.cwd} does not exist`)

  const prepared = options.backend.spawn(options.command, options.cwd, options.tty)

  const id = crypto.randomUUID()
  let output = ''
  let dropped = false
  let exitCode: number | undefined
  let killed = false
  let watched = false
  const waiters = new Set<() => void>()
  const terminalDecoder = new TextDecoder()

  const append = (text: string): void => {
    output += text
    if (output.length > MAX_BUFFERED_OUTPUT) {
      output = output.slice(-MAX_BUFFERED_OUTPUT)
      dropped = true
    }
  }

  const pump = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    const decoder = new TextDecoder()
    for await (const chunk of stream)
      append(decoder.decode(chunk, { stream: true }))
    append(decoder.decode())
  }

  const terminal = options.tty
    ? new Bun.Terminal({
        cols: 120,
        data: (_terminal, data) => append(terminalDecoder.decode(data, { stream: true })),
        rows: 40,
      })
    : undefined

  const spawnOptions = {
    cwd: options.cwd,
    env: prepared.env,
  }
  const piped = terminal === undefined
    ? Bun.spawn(prepared.argv, {
        ...spawnOptions,
        stderr: 'pipe',
        stdin: 'pipe',
        stdout: 'pipe',
      })
    : undefined
  const proc = piped ?? Bun.spawn(prepared.argv, { ...spawnOptions, terminal })
  const pumps = piped === undefined
    ? []
    : [
        pump(piped.stdout),
        pump(piped.stderr),
      ]

  const notify = (): void => {
    for (const wake of waiters)
      wake()
    waiters.clear()
  }

  void proc.exited.then(async (code) => {
    await Promise.allSettled(pumps)
    if (terminal !== undefined)
      await Bun.sleep(TRAILING_OUTPUT_GRACE_MS)
    terminal?.close()
    exitCode = code
    const endedOutput = output
    const notifyOnEnd = watched && waiters.size === 0 && !killed
    notify()
    if (notifyOnEnd) {
      onEnd({
        command: options.command,
        exitCode: code,
        output: endedOutput,
        sessionId: id,
      })
    }
  }).catch((error: unknown) => {
    console.warn('[ravu/shell] a session ended badly:', errorMessageFrom(error))
  })

  return {
    close: async (input) => {
      await piped?.stdin.write(input)
      await piped?.stdin.end()
    },
    ended: () => exitCode !== undefined,
    id,
    kill: () => {
      killed = true
      proc.kill('SIGKILL')
      terminal?.close()
    },
    read: async (yieldMs, watch = false) => {
      if (exitCode === undefined) {
        await new Promise<void>((resolve) => {
          let timer: ReturnType<typeof setTimeout> | undefined
          const wake = (): void => {
            if (timer !== undefined)
              clearTimeout(timer)
            resolve()
          }
          timer = setTimeout(() => {
            waiters.delete(wake)
            resolve()
          }, yieldMs)
          waiters.add(wake)
        })
      }
      watched = exitCode === undefined && (watched || watch)
      const text = dropped
        ? `[earlier output dropped]\n${output}`
        : output
      output = ''
      dropped = false
      return { exitCode, output: text }
    },
    write: async (input) => {
      if (input === '' || exitCode !== undefined)
        return
      terminal?.write(input)
      await piped?.stdin.write(input)
      await piped?.stdin.flush()
    },
  }
}

export interface Sessions {
  finish: (id: string) => void
  get: (id: string) => Session | undefined
  running: () => boolean
  start: (options: StartSessionOptions) => Promise<Session>
  stopAll: () => void
}

export const createSessions = (onEnd: (sessionEnd: SessionEnd) => void): Sessions => {
  const sessions = new Map<string, Session>()

  return {
    finish: (id) => {
      sessions.delete(id)
    },
    get: id => sessions.get(id),
    running: () => [
      ...sessions.values(),
    ].some(session => !session.ended()),
    start: async (options) => {
      const session = await startSession(options, onEnd)
      sessions.set(session.id, session)
      return session
    },
    stopAll: () => {
      for (const session of sessions.values())
        session.kill()
      sessions.clear()
    },
  }
}
