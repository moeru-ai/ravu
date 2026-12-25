import type { Database } from 'bun:sqlite'

export interface Boundary {
  id: number
  name: string
}

type Kind = 'blocked' | 'followed' | 'muted'

export const createBoundaries = (db: Database) => {
  const save = (kind: Kind, id: number, name: string): void => {
    db.query(`INSERT INTO ${kind} (user_id, name, at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET name = excluded.name, at = excluded.at`)
      .run(id, name, Date.now())
  }

  const remove = (kind: Kind, id: number): void => {
    db.query(`DELETE FROM ${kind} WHERE user_id = ?`).run(id)
  }

  const holds = (kind: Kind, id: number): boolean => db.query<{ found: number }, [number]>(
    `SELECT EXISTS(SELECT 1 FROM ${kind} WHERE user_id = ?) AS found`,
  ).get(id)?.found === 1

  const list = (kind: Kind): Boundary[] => db.query<Boundary, []>(
    `SELECT user_id AS id, name FROM ${kind} ORDER BY at ASC, user_id ASC`,
  ).all()

  return {
    block: (id: number, name: string) => save('blocked', id, name),
    follow: (id: number, name = '') => save('followed', id, name),
    isBlocked: (id: number) => holds('blocked', id),
    isFollowed: (id: number) => holds('followed', id),
    isMuted: (id: number) => holds('muted', id),
    listBlocked: () => list('blocked'),
    listFollowed: () => list('followed'),
    listMuted: () => list('muted'),
    mute: (id: number, name: string) => save('muted', id, name),
    unblock: (id: number) => remove('blocked', id),
    unfollow: (id: number) => remove('followed', id),
    unmute: (id: number) => remove('muted', id),
  }
}

export type Boundaries = ReturnType<typeof createBoundaries>
