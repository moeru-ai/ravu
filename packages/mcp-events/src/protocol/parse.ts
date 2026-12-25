import { z } from 'zod'

const nonEmptyStringSchema = z.string().min(1)
const recordSchema = z.record(z.string(), z.unknown())
const cursorSchema = z.string().nullish().transform(value => value ?? null)

export const eventDescriptorSchema = z.object({
  _meta: recordSchema.optional(),
  delivery: z.array(z.enum(['poll', 'push', 'webhook'])).optional(),
  description: z.string().optional(),
  inputSchema: recordSchema.optional(),
  name: nonEmptyStringSchema,
  payloadSchema: recordSchema.optional(),
})

export const listEventsResultSchema = z.object({
  events: z.array(eventDescriptorSchema),
  nextCursor: z.string().optional(),
  resultType: z.literal('complete').optional(),
})

export const eventOccurrenceSchema = z.object({
  _meta: recordSchema.optional(),
  cursor: cursorSchema,
  data: recordSchema,
  eventId: nonEmptyStringSchema,
  name: nonEmptyStringSchema,
  timestamp: nonEmptyStringSchema,
})

export const pollResultSchema = z.object({
  cursor: cursorSchema,
  events: z.array(eventOccurrenceSchema),
  hasMore: z.boolean(),
  nextPollMs: z.number().min(0).optional(),
  resultType: z.literal('complete').optional(),
  truncated: z.boolean(),
})

export const eventsActiveSchema = z.object({
  cursor: cursorSchema,
  heartbeatMs: z.number().positive().optional(),
  truncated: z.boolean().optional(),
})

export const eventsHeartbeatSchema = z.object({
  cursor: cursorSchema,
})

export const eventsErrorSchema = z.object({
  error: z.object({
    code: z.number().int(),
    data: recordSchema.optional(),
    message: z.string(),
  }),
})

export type EventOccurrence = z.infer<typeof eventOccurrenceSchema>
export type PollResult = z.infer<typeof pollResultSchema>

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const parseEventOccurrence = (value: unknown): EventOccurrence | null => {
  const parsed = eventOccurrenceSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export const parsePollResult = (value: unknown): null | PollResult => {
  const parsed = pollResultSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
