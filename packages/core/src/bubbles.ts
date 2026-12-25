import { z } from 'zod'

export const bubbleText = z.union([
  z.string().min(1),
  z.array(z.string().min(1)).min(1),
])

const jsonBubbles = z.string()
  .startsWith('[')
  .transform((text, context) => {
    try {
      return JSON.parse(text) as unknown
    }
    catch {
      context.addIssue({ code: 'custom', message: 'not JSON' })
      return z.NEVER
    }
  })
  .pipe(z.array(z.string().min(1)).min(1))

/** Models often pass a list of bubbles as one JSON string, so a string that parses as one is split too. */
export const bubblesOf = (text: z.infer<typeof bubbleText>): string[] => {
  if (typeof text !== 'string')
    return text
  const parsed = jsonBubbles.safeParse(text.trim())
  return parsed.success
    ? parsed.data
    : [text]
}
