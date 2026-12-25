import type { RavuchatProcess } from './helpers'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { callTool, createFakeDiscord, createFakeSlack, makeDirectory, pollEvents, removeDirectory, resultText, startRavuchat, waitForEvents } from './helpers'

const SLACK_SECRETS = {
  SLACK_APP_TOKEN: 'xapp-test',
  SLACK_BOT_TOKEN: 'xoxb-test',
}

let dir: string
let discord: ReturnType<typeof createFakeDiscord>
let slack: ReturnType<typeof createFakeSlack>
let ravuchat: RavuchatProcess
let nextEvent = 1

const slackEvent = (event: Record<string, unknown>) => {
  const id = nextEvent
  nextEvent += 1
  return {
    body: {
      event,
      event_id: `Ev${id}`,
      event_time: 1700000000,
      team_id: 'T1',
      type: 'event_callback',
    },
    eventType: 'events_api',
    retryNum: 0,
    timestamp: Date.now(),
    type: 'socket_event',
  }
}

const deliverSlack = async (event: Record<string, unknown>): Promise<void> =>
  ravuchat.deliverTo('slack', slackEvent(event), { 'x-slack-socket-token': 'xapp-test' })

const directMessage = async (id: number, content: string): Promise<void> =>
  deliverSlack({
    channel: 'D1',
    channel_type: 'im',
    text: content,
    ts: `1700000000.00010${id}`,
    type: 'message',
    user: 'U1',
  })

const channelMessage = async (id: number, text: string, mention: boolean): Promise<void> =>
  deliverSlack({
    channel: 'C1',
    channel_type: 'channel',
    text,
    ts: `1700000000.00020${id}`,
    type: mention
      ? 'app_mention'
      : 'message',
    user: 'U1',
  })

const start = async (options: {
  forwarders?: string[]
  platforms?: Record<string, { allowServers?: string[], allowUsers?: string[] }>
  secrets?: Record<string, string>
} = {}): Promise<void> => {
  ravuchat = await startRavuchat({
    config: {
      platforms: options.platforms ?? {
        discord: {
          allowServers: ['guild-1'],
          allowUsers: ['u1'],
        },
        slack: {
          allowServers: ['T1'],
          allowUsers: ['U1'],
        },
      },
    },
    dir,
    discordApi: discord.url,
    forwarders: options.forwarders ?? ['discord', 'slack'],
    secrets: options.secrets ?? SLACK_SECRETS,
    slackApi: slack.url,
  })
}

beforeEach(() => {
  dir = makeDirectory()
  discord = createFakeDiscord()
  slack = createFakeSlack()
  nextEvent = 1
})

afterEach(async () => {
  await ravuchat?.close()
  await discord.stop()
  await slack.stop()
  removeDirectory(dir)
})

describe('more platforms', () => {
  it('runs Discord and Slack at once', async () => {
    await start()
    await ravuchat.deliver({
      author: { id: 'u1', name: 'Ada' },
      channel: 'dm-1',
      content: 'from Discord',
      id: 'm1',
    })
    await directMessage(1, 'from Slack')

    const poll = await waitForEvents(ravuchat.client, null, 2)

    expect(poll.events).toHaveLength(2)
    expect(poll.events.map(event => event._meta?.['ravu/scene'])).toContain('discord:@me:dm-1')
    expect(poll.events.map(event => event._meta?.['ravu/scene'])).toContain('slack:D1:')
    expect(poll.events.flatMap(event => event._meta?.['ravu/people'] ?? [])).toEqual(expect.arrayContaining(['discord:u1', 'slack:U1']))
  })

  it('answers a Slack mention in a channel and stays quiet otherwise', async () => {
    await start()
    await channelMessage(1, 'just chatting', false)
    expect((await pollEvents(ravuchat.client, null)).events).toHaveLength(0)

    await channelMessage(2, '<@UBOT> are you there', true)
    const poll = await waitForEvents(ravuchat.client, null, 1)

    expect(poll.events).toHaveLength(1)
    expect(poll.events[0]).toMatchObject({
      _meta: {
        'ravu/people': ['slack:U1'],
        'ravu/scene': 'slack:C1:1700000000.000202',
      },
    })
  })

  it('drops a Slack workspace that is not in allowServers, and still takes a direct message', async () => {
    await start({
      forwarders: ['slack'],
      platforms: {
        slack: {
          allowServers: ['T2'],
          allowUsers: ['U1'],
        },
      },
    })
    await channelMessage(1, '<@UBOT> hello', true)
    await directMessage(2, 'hello in private')

    const poll = await waitForEvents(ravuchat.client, null, 1)

    expect(poll.events).toHaveLength(1)
    expect(String((poll.events[0].data as { text: string }).text)).toContain('hello in private')
  })

  it('skips a platform whose keys are missing and keeps the others', async () => {
    await start({
      forwarders: ['discord'],
      secrets: {},
    })
    await ravuchat.deliver({
      author: { id: 'u1', name: 'Ada' },
      channel: 'dm-1',
      content: 'still here',
      id: 'm1',
    })

    expect(ravuchat.stderrText()).toContain('skipping slack: SLACK_APP_TOKEN and SLACK_BOT_TOKEN are not set')
    expect((await waitForEvents(ravuchat.client, null, 1)).events).toHaveLength(1)
  })
})

describe('a restart', () => {
  it('delivers a direct message sent while it was down', async () => {
    await start()
    await directMessage(1, 'before')
    const first = await waitForEvents(ravuchat.client, null, 1)
    expect(first.events).toHaveLength(1)
    await pollEvents(ravuchat.client, first.cursor)
    await ravuchat.close()

    slack.add('D1', { text: 'while away', ts: '1700000000.000300', user: 'U1' })
    await start()

    const poll = await waitForEvents(ravuchat.client, null, 1)

    expect(poll.events).toHaveLength(1)
    expect(poll.events[0]._meta?.['ravu/scene']).toBe('slack:D1:')
    expect(String((poll.events[0].data as { text: string }).text)).toContain('while away')
  })
})

describe('slack tools', () => {
  it('sends a message to a Slack thread', async () => {
    await start()

    const result = await callTool(ravuchat.client, 'send', { scene: 'slack:D1:', text: 'hello' })

    expect(resultText(result)).toBe('sent message 1700000000.000200')
    expect(slack.requests.some(request => request.path.endsWith('/chat.postMessage'))).toBe(true)
  })

  it('reports a scene for a platform that is not running', async () => {
    await start({
      forwarders: ['slack'],
      platforms: {
        slack: {
          allowServers: ['T1'],
          allowUsers: ['U1'],
        },
      },
    })

    const result = await callTool(ravuchat.client, 'send', { scene: 'matrix:!room:server', text: 'hello' })

    expect(result.isError).toBe(true)
    expect(resultText(result)).toContain('no platform named \'matrix\' is running')
  })
})
