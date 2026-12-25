import type { Bot } from 'grammy'

import type { RavugramConfig } from '../config'
import type { Media } from '../media'
import type { Speech } from '../send'
import type { RavugramStore } from '../store'

export interface ToolContext {
  api: Bot['api']
  config: RavugramConfig
  media: Media
  speech: Speech
  store: RavugramStore
}
