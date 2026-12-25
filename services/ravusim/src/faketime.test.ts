import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { createSimClock } from './clock'
import { offsetFileOf, withFaketime, writeOffset } from './faketime'

const HOUR = 3_600_000

describe('her shell on virtual time', () => {
  it('keeps the offset file at the virtual time minus the real time, across a jump', () => {
    const data = mkdtempSync(join(tmpdir(), 'ravu-faketime-'))
    try {
      const clock = createSimClock(Date.now() + HOUR)
      const file = offsetFileOf(data)
      writeOffset(file, clock)
      expect(readFileSync(file, 'utf8')).toBe('+3600s\n')
      clock.setTimeout(() => {}, 5 * HOUR)
      clock.skip(Date.now() + 24 * HOUR)
      writeOffset(file, clock)
      expect(readFileSync(file, 'utf8')).toBe('+21600s\n')
    }
    finally {
      rmSync(data, { force: true, recursive: true })
    }
  })

  it('writes a negative offset for a start before now', () => {
    const data = mkdtempSync(join(tmpdir(), 'ravu-faketime-'))
    try {
      const file = offsetFileOf(data)
      writeOffset(file, createSimClock(Date.now() - 2 * HOUR))
      expect(readFileSync(file, 'utf8')).toBe('-7200s\n')
    }
    finally {
      rmSync(data, { force: true, recursive: true })
    }
  })

  it('adds the three variables to each configured shell backend beside the owner\'s env', () => {
    const plugins = withFaketime({
      'shell-docker': {
        env: { KEEP: '1' },
      },
      'shell-local': {},
      'sleep': true,
    }, '/run/data/docker/home/.faketime', '/usr/lib/x86_64-linux-gnu/faketime/libfaketime.so.1')
    expect(plugins['shell-docker']).toEqual({
      env: {
        FAKETIME_NO_CACHE: '1',
        FAKETIME_TIMESTAMP_FILE: '/root/.faketime',
        KEEP: '1',
        LD_PRELOAD: '/usr/local/lib/libfaketime.so.1',
      },
    })
    expect(plugins['shell-local']).toEqual({
      env: {
        FAKETIME_NO_CACHE: '1',
        FAKETIME_TIMESTAMP_FILE: '/run/data/docker/home/.faketime',
        LD_PRELOAD: '/usr/lib/x86_64-linux-gnu/faketime/libfaketime.so.1',
      },
    })
    expect(plugins.sleep).toBe(true)
  })

  it('leaves the local shell alone when no library is found', () => {
    expect(withFaketime({ 'shell-local': {} }, '/f', undefined)['shell-local']).toEqual({})
  })
})
