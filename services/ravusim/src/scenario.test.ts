import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { writeScenario } from '../test/helpers'
import { isAway, readScenario } from './scenario'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { force: true, recursive: true })
})

describe('readScenario', () => {
  it('parses local start, messages and overnight away windows with Temporal', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ravusim-scenario-'))
    dirs.push(dir)
    const path = writeScenario(dir, [
      'start = "2026-11-23T06:00"',
      'days = 1',
      '',
      '[owner]',
      'name = "RAVU"',
      '',
      '[[owner.away]]',
      'from = "23:30"',
      'to = "07:30"',
      '',
      '[[messages]]',
      'at = "2026-11-23T08:05"',
      'text = "Morning"',
      '',
    ].join('\n'))

    const scenario = readScenario(path, 'UTC')
    expect(scenario.start).toBe(Date.parse('2026-11-23T06:00:00Z'))
    expect(scenario.end).toBe(Date.parse('2026-11-24T06:00:00Z'))
    expect(scenario.messages).toEqual([
      {
        at: Date.parse('2026-11-23T08:05:00Z'),
        text: 'Morning',
      },
    ])
    expect(scenario.away).toEqual([
      {
        from: Date.parse('2026-11-23T06:00:00Z'),
        to: Date.parse('2026-11-23T07:30:00Z'),
      },
      {
        from: Date.parse('2026-11-23T23:30:00Z'),
        to: Date.parse('2026-11-24T06:00:00Z'),
      },
    ])
    expect(isAway(scenario.away, Date.parse('2026-11-23T07:00:00Z'))).toBe(true)
    expect(isAway(scenario.away, Date.parse('2026-11-23T07:30:00Z'))).toBe(false)
  })

  it('parses a group with members and messages', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ravusim-group-'))
    dirs.push(dir)
    const path = writeScenario(dir, [
      'start = "2026-12-01T08:00"',
      'days = 1',
      '',
      '[owner]',
      'name = "Kwa"',
      '',
      '[group]',
      'name = "Moeru"',
      '',
      '[[group.members]]',
      'name = "Lin"',
      'persona = "A student."',
      '',
      '[[group.messages]]',
      'at = "2026-12-01T10:00"',
      'from = "Lin"',
      'text = "anyone know a good terminal editor?"',
      '',
      '[[group.messages]]',
      'at = "2026-12-01T10:05"',
      'from = "Kwa"',
      'text = "Helix is worth a try."',
      '',
    ].join('\n'))

    const scenario = readScenario(path, 'UTC')
    expect(scenario.group).toEqual({
      members: [
        { name: 'Lin', persona: 'A student.' },
      ],
      messages: [
        {
          at: Date.parse('2026-12-01T10:00:00Z'),
          from: 'Lin',
          text: 'anyone know a good terminal editor?',
        },
        {
          at: Date.parse('2026-12-01T10:05:00Z'),
          from: 'Kwa',
          text: 'Helix is worth a try.',
        },
      ],
      name: 'Moeru',
    })
  })

  it('rejects a group message from someone who is not a member or the owner', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ravusim-group-bad-from-'))
    dirs.push(dir)
    const path = writeScenario(dir, [
      'start = "2026-12-01T08:00"',
      'days = 1',
      '',
      '[owner]',
      'name = "Kwa"',
      '',
      '[group]',
      'name = "Moeru"',
      '',
      '[[group.members]]',
      'name = "Lin"',
      'persona = "A student."',
      '',
      '[[group.messages]]',
      'at = "2026-12-01T10:00"',
      'from = "Nobody"',
      'text = "hello"',
      '',
    ].join('\n'))

    expect(() => readScenario(path, 'UTC')).toThrow('\'Nobody\' is not a member or the owner.')
  })

  it('rejects a group member with the owner name or a duplicate name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ravusim-group-bad-member-'))
    dirs.push(dir)
    const path = writeScenario(dir, [
      'start = "2026-12-01T08:00"',
      'days = 1',
      '',
      '[owner]',
      'name = "Kwa"',
      '',
      '[group]',
      'name = "Moeru"',
      '',
      '[[group.members]]',
      'name = "Kwa"',
      'persona = "The owner."',
      '',
      '[[group.members]]',
      'name = "Lin"',
      'persona = "A student."',
      '',
      '[[group.members]]',
      'name = "Lin"',
      'persona = "Another student."',
      '',
    ].join('\n'))

    const parse = () => readScenario(path, 'UTC')
    expect(parse).toThrow('\'Kwa\' is the owner\'s name.')
    expect(parse).toThrow('\'Lin\' is already a member.')
  })

  it('handles DST transitions using the zone wall clock', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ravusim-dst-'))
    dirs.push(dir)
    const path = writeScenario(dir, [
      'start = "2026-03-08T00:00"',
      'days = 1',
      '',
      '[owner]',
      'name = "RAVU"',
      '',
      '[[owner.away]]',
      'from = "09:00"',
      'to = "18:00"',
      '',
    ].join('\n'))

    const scenario = readScenario(path, 'America/New_York')
    expect(scenario.away).toEqual([
      {
        from: Date.parse('2026-03-08T09:00:00-04:00'),
        to: Date.parse('2026-03-08T18:00:00-04:00'),
      },
    ])
  })
})
