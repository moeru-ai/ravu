import type { MessageEntity } from 'grammy/types'
import type { Nodes } from 'mdast'

import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'

import { unified } from 'unified'

export interface FormattedText {
  entities: MessageEntity[]
  text: string
}

const TEXT_LIMIT = 4096
const parser = unified().use(remarkParse).use(remarkGfm)

const isHighSurrogate = (code: number): boolean => code >= 0xD800 && code <= 0xDBFF

const isLowSurrogate = (code: number): boolean => code >= 0xDC00 && code <= 0xDFFF

const markOf = (node: Nodes): undefined | { type: 'bold' | 'italic' | 'strikethrough' } | { type: 'text_link', url: string } => {
  if (node.type === 'strong')
    return { type: 'bold' }
  if (node.type === 'emphasis')
    return { type: 'italic' }
  if (node.type === 'delete')
    return { type: 'strikethrough' }
  if (node.type === 'link' && /^https?:/.test(node.url))
    return { type: 'text_link', url: node.url }
  return undefined
}

const startOf = (node: Nodes): number => node.position?.start.offset ?? 0

const endOf = (node: Nodes): number => node.position?.end.offset ?? 0

export const splitFormattedText = ({ entities, text }: FormattedText): FormattedText[] => {
  if (text.length <= TEXT_LIMIT) {
    return [
      { entities, text },
    ]
  }
  const chunks: FormattedText[] = []
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + TEXT_LIMIT, text.length)
    if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end)))
      end -= 1
    const chunkEntities: MessageEntity[] = []
    for (const entity of entities) {
      const entityEnd = entity.offset + entity.length
      if (entityEnd <= start || entity.offset >= end)
        continue
      const from = Math.max(entity.offset, start)
      chunkEntities.push({
        ...entity,
        length: Math.min(entityEnd, end) - from,
        offset: from - start,
      })
    }
    chunks.push({
      entities: chunkEntities,
      text: text.slice(start, end),
    })
    start = end
  }
  return chunks
}

export const formatTelegramText = (markdown: string): FormattedText => {
  const entities: MessageEntity[] = []
  let text = ''

  const walk = (node: Nodes): void => {
    const offset = text.length
    if (node.type === 'text') {
      text += node.value
      return
    }
    if (node.type === 'code' || node.type === 'inlineCode') {
      text += node.value
      entities.push(node.type === 'inlineCode' || node.lang == null
        ? {
            length: node.value.length,
            offset,
            type: node.type === 'code'
              ? 'pre'
              : 'code',
          }
        : {
            language: node.lang,
            length: node.value.length,
            offset,
            type: 'pre',
          })
      return
    }
    if (!('children' in node)) {
      text += markdown.slice(startOf(node), endOf(node))
      return
    }

    const mark = node.children.length > 0
      ? markOf(node)
      : undefined
    let at = mark === undefined
      ? startOf(node)
      : startOf(node.children[0])
    for (const child of node.children) {
      text += markdown.slice(at, startOf(child))
      walk(child)
      at = endOf(child)
    }
    if (mark === undefined)
      text += markdown.slice(at, endOf(node))
    else
      entities.push({ ...mark, length: text.length - offset, offset })
  }

  walk(parser.parse(markdown))
  return { entities, text }
}
