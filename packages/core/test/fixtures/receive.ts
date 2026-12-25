import type { EventData, RavuHost } from '../../src'

export const receive = async ({ host }: { host: RavuHost }, data: EventData, key?: string): Promise<void> => {
  await host.ravu.commit([
    {
      data: { ...data, capability: data.capability ?? 'test' },
      key,
      kind: 'event',
    },
  ])
}
