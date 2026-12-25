import type { ImageModel } from '@xsai/image'

import { generations } from '@xsai/image'

import { baseURLOf } from './providers'

export interface ImageOptions {
  apiKey?: string
  baseURL?: string
  model?: string
}

const DEFAULT_MODEL = 'gpt-image-1'

export const imageModel = (name: string, options: ImageOptions): ImageModel => generations({
  apiKey: options.apiKey,
  baseURL: baseURLOf('image', name, options.baseURL),
  model: options.model ?? DEFAULT_MODEL,
})
