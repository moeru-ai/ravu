const formats = new Map<string, (at: number) => string>()

export const momentFormat = (timeZone: string): ((at: number) => string) => {
  const known = formats.get(timeZone)
  if (known !== undefined)
    return known
  const format = new Intl.DateTimeFormat('en-CA', {
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
    minute: '2-digit',
    month: '2-digit',
    timeZone,
    year: 'numeric',
  })
  const moment = (at: number): string => {
    const parts = Object.fromEntries(format.formatToParts(at).flatMap(part => part.type === 'literal'
      ? []
      : [
          [part.type, part.value],
        ]))
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
  }
  formats.set(timeZone, moment)
  return moment
}
