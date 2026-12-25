import type { Entry } from '@ravu/journal'

declare module '@ravu/journal' {
  interface EntryMap {
    bond: BondData
  }
}

export interface Bond {
  beganAt: number
  personId: string
  reason: string
}

export interface BondData {
  action: 'begin' | 'end'
  personId: string
  reason: string
}

export interface State {
  bonds: readonly Bond[]
  owners: readonly string[]
}

export interface Tick {
  at: number
  entry?: Entry
}

export const initialState = (): State => ({
  bonds: [],
  owners: [],
})

export const fold = (state: State, tick: Tick): State => {
  const { entry } = tick
  if (entry?.kind === 'event') {
    if (entry.data.owners === undefined)
      return state
    return {
      ...state,
      owners: [
        ...new Set([
          ...state.owners,
          ...entry.data.owners,
        ]),
      ],
    }
  }
  if (entry?.kind !== 'bond')
    return state
  if (entry.data.action === 'end') {
    return {
      bonds: state.bonds.filter(bond => bond.personId !== entry.data.personId),
      owners: state.owners,
    }
  }
  return {
    bonds: [
      ...state.bonds.filter(bond => bond.personId !== entry.data.personId),
      {
        beganAt: entry.at,
        personId: entry.data.personId,
        reason: entry.data.reason,
      },
    ],
    owners: state.owners,
  }
}
