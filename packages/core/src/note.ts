const NOTE = '<system note'

export const isNote = (text: string): boolean =>
  text.startsWith(`${NOTE}=`)
  || text.startsWith('<context source=')
  || text.startsWith('<card>\n')
  || text.startsWith('<summary>\n')

export const systemNote = (name: string, lines: readonly string[]): string =>
  [`${NOTE}="${name}">`, ...lines, '</system>'].join('\n')

export const systemNoteLine = (name: string, text: string): string =>
  `${NOTE}="${name}">${text}</system>`

export const band = (value: number, bands: readonly (readonly [number, string | undefined])[]): string | undefined =>
  bands.find(([limit]) => value < limit)?.[1]

export const dayOf = (at: number, now: number, timeZone: string): 'earlier' | 'today' | 'yesterday' => {
  const day = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(timeZone).toPlainDate()
  const today = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timeZone).toPlainDate()
  if (day.equals(today))
    return 'today'
  if (day.equals(today.subtract({ days: 1 })))
    return 'yesterday'
  return 'earlier'
}

export const formatMoment = (timeZone: string): Intl.DateTimeFormat => new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone,
})
