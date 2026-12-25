import { describe, expect, it } from 'vitest'

import { createPlatforms } from '../src/platforms'
import { fakeMessage } from './helpers'

const KEYS = {
  DISCORD_APPLICATION_ID: 'app-1',
  DISCORD_BOT_TOKEN: 'discord-token',
  MATRIX_ACCESS_TOKEN: 'matrix-token',
  MATRIX_BASE_URL: 'https://matrix.example',
  SLACK_APP_TOKEN: 'xapp-1',
  SLACK_BOT_TOKEN: 'xoxb-1',
}

describe('the adapter list', () => {
  it('builds one adapter per named platform, and only Discord and Slack listen', () => {
    const { platforms, reports } = createPlatforms(['discord', 'slack', 'matrix'], KEYS)

    expect(reports).toEqual([])
    expect(platforms.map(platform => platform.adapter.name)).toEqual(['discord', 'slack', 'matrix'])
    expect(platforms.filter(platform => platform.listen !== undefined).map(platform => platform.adapter.name)).toEqual(['discord', 'slack'])
  })

  it('reports a platform whose keys are missing and keeps the others', () => {
    const { platforms, reports } = createPlatforms(['slack', 'discord'], {
      ...KEYS,
      SLACK_APP_TOKEN: undefined,
    })

    expect(platforms.map(platform => platform.adapter.name)).toEqual(['discord'])
    expect(reports).toEqual(['skipping slack: SLACK_APP_TOKEN is not set'])
  })

  it('reads the Slack server from team when team_id is absent', () => {
    const { platforms } = createPlatforms(['slack'], KEYS)
    const slack = platforms[0]
    const thread = 'slack:C1:1700000000.000100'

    expect(slack.serverOf(fakeMessage({
      id: 'm1',
      raw: { team: 'T9' },
      text: 'hi',
      threadId: thread,
    }))).toBe('T9')
    expect(slack.serverOf(fakeMessage({
      id: 'm2',
      raw: { team: 'T9', team_id: 'T1' },
      text: 'hi',
      threadId: thread,
    }))).toBe('T1')
  })

  it('reports a platform ravuchat does not know', () => {
    const { platforms, reports } = createPlatforms(['teams'], KEYS)

    expect(platforms).toEqual([])
    expect(reports).toEqual(['the platform \'teams\' is not one ravuchat knows'])
  })
})

describe('matrix mentions and edits', () => {
  const BOT = '@ravu:example.org'
  const THREAD = 'matrix:!room:example.org'
  const matrixPlatform = () => {
    const { platforms } = createPlatforms(['matrix'], { ...KEYS, MATRIX_USER_ID: BOT })
    return platforms[0]
  }
  const messageWithRaw = (raw: unknown) => fakeMessage({
    id: 'm1',
    raw,
    text: 'hi',
    threadId: THREAD,
  })

  it('accepts structured mentions and matrix.to links', () => {
    const matrix = matrixPlatform()

    expect(matrix.mentionReported(messageWithRaw({
      getContent: () => ({
        'm.mentions': {
          user_ids: [BOT],
        },
      }),
    }))).toBe(true)
    expect(matrix.mentionReported(messageWithRaw({
      'm.mentions': {
        user_ids: [BOT],
      },
    }))).toBe(true)
    expect(matrix.mentionReported(messageWithRaw({
      formatted_body: `<a href="https://matrix.to/#/${BOT}">ravu</a>`,
    }))).toBe(true)
    expect(matrix.mentionReported(messageWithRaw({
      formatted_body: `<a href="https://matrix.to/#/${encodeURIComponent(BOT)}">ravu</a>`,
    }))).toBe(true)
  })

  it('rejects room mentions, plain-text bot names, and mentions of others', () => {
    const matrix = matrixPlatform()

    expect(matrix.mentionReported(messageWithRaw({
      'body': '@room hello',
      'formatted_body': '@room hello',
      'm.mentions': { room: true },
    }))).toBe(false)
    expect(matrix.mentionReported(messageWithRaw({
      body: '@ravu hello',
      formatted_body: '@ravu hello',
    }))).toBe(false)
    expect(matrix.mentionReported(messageWithRaw({
      'm.mentions': {
        user_ids: ['@ada:example.org'],
      },
    }))).toBe(false)
  })

  it('ignores Matrix replacement edits', () => {
    const matrix = matrixPlatform()

    expect(matrix.ignoreMessage?.(messageWithRaw({
      getRelation: () => ({ rel_type: 'm.replace' }),
    }))).toBe(true)
    expect(matrix.ignoreMessage?.(messageWithRaw({
      getContent: () => ({
        'm.relates_to': { rel_type: 'm.replace' },
      }),
    }))).toBe(true)
    expect(matrix.ignoreMessage?.(messageWithRaw({
      getContent: () => ({
        'm.relates_to': { rel_type: 'm.reference' },
      }),
    }))).toBe(false)
    expect(matrix.ignoreMessage?.(messageWithRaw({ body: 'hello' }))).toBe(false)
  })
})
