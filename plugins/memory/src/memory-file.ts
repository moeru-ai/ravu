import { systemNoteLine } from '@ravu/core'
import { escapeText } from 'entities'

import { MEMORY_LIMIT } from './memory'

const memoryText = (memory: string): string => memory.length > MEMORY_LIMIT
  ? `MEMORY.md is ${memory.length} characters, over the ${MEMORY_LIMIT} limit. Tidy it so the next version fits.`
  : memory

export const memoryFileBlock = (memory: string): string => systemNoteLine('memory', escapeText(memoryText(memory)))
