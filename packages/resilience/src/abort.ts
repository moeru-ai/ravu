export const raceAbort = async <T>(work: Promise<T>, signal: AbortSignal): Promise<T> => {
  let remove = (): void => {}
  const aborted = new Promise<never>((_, reject) => {
    const abort = (): void => reject(signal.reason)
    if (signal.aborted) {
      abort()
      return
    }
    signal.addEventListener('abort', abort, { once: true })
    remove = () => signal.removeEventListener('abort', abort)
  })
  try {
    return await Promise.race([work, aborted])
  }
  finally {
    remove()
  }
}
