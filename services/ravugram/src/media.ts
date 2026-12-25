import type { CallToolResult } from '@modelcontextprotocol/server'
import type { Bot } from 'grammy'
import type { Animation, Message, PhotoSize, Sticker } from 'grammy/types'

import type { RavugramStore, ReceivedSticker, StoredMedia } from './store'

import { stderr } from 'node:process'

import { errorMessageFrom } from '@moeru/std/error'
import { contentBlock } from '@ravu/mcp-events'

import { captionOf, durationMark, messageText, videoMark, withCaption } from './message-text'

const PHOTO_WINDOW_SIDE = 800

const TELEGRAM_FETCH_LIMIT = 20 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 30_000

interface AudioMedia {
  duration: number
  file_id: string
  file_size?: number
  mime_type?: string
}

interface MediaOptions {
  api: Bot['api']
  apiRoot: string
  store: RavugramStore
  token: string
}

interface ReceivedMessage {
  content?: unknown
  media?: StoredMedia
  sticker?: ReceivedSticker
  text: string
}

export const readSticker = (sticker: Sticker): ReceivedSticker => {
  const animated = sticker.is_animated || sticker.is_video
  const thumbnail = sticker.thumbnail?.file_id
  return {
    emoji: sticker.emoji ?? '',
    fileId: sticker.file_id,
    fileUniqueId: sticker.file_unique_id,
    imageFileId: animated && thumbnail !== undefined
      ? thumbnail
      : sticker.file_id,
    imageMimeType: !animated
      ? 'image/webp'
      : thumbnail === undefined
        ? sticker.is_video
          ? 'video/webm'
          : 'application/x-tgsticker'
        : 'image/jpeg',
    setName: sticker.set_name ?? '',
  }
}

const STICKER_NAMES: Record<string, string> = {
  'application/x-tgsticker': 'sticker.tgs',
  'image/jpeg': 'sticker.jpg',
  'image/webp': 'sticker.webp',
  'video/webm': 'sticker.webm',
}

const VIDEO_STICKER_NAME = STICKER_NAMES['video/webm']

const stickerText = (sticker: Sticker): string => [
  'sticker',
  sticker.emoji ?? '',
  sticker.set_name === undefined
    ? ''
    : `set=${JSON.stringify(sticker.set_name)}`,
].filter(part => part !== '').join(' ')

export const createMedia = ({ api, apiRoot, store, token }: MediaOptions) => {
  const fetchFailure = (description: string, error: unknown): string => {
    const line = `${description} could not be fetched: ${errorMessageFrom(error)}`
    stderr.write(`ravugram: ${line}\n`)
    return line
  }

  const downloadFile = async (fileId: string): Promise<Uint8Array<ArrayBuffer>> => {
    const file = await api.getFile(fileId)
    if (file.file_path === undefined)
      throw new Error('Telegram returned no file path')
    if (file.file_size !== undefined && file.file_size > TELEGRAM_FETCH_LIMIT)
      throw new Error(`the file is over Telegram's ${TELEGRAM_FETCH_LIMIT / 1024 / 1024} MB fetch limit`)
    const response = await fetch(`${apiRoot}/file/bot${token}/${file.file_path}`, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    })
    if (!response.ok)
      throw new Error(`Telegram returned ${response.status} for ${file.file_path}`)
    const declared = Number.parseInt(response.headers.get('content-length') ?? '', 10)
    if (Number.isFinite(declared) && declared > TELEGRAM_FETCH_LIMIT)
      throw new Error(`the file is over Telegram's ${TELEGRAM_FETCH_LIMIT / 1024 / 1024} MB fetch limit`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > TELEGRAM_FETCH_LIMIT)
      throw new Error(`the file is over Telegram's ${TELEGRAM_FETCH_LIMIT / 1024 / 1024} MB fetch limit`)
    return bytes
  }

  const firstFrame = async (webm: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> => {
    const ffmpeg = Bun.spawn([
      'ffmpeg',
      '-hide_banner',
      '-loglevel',
      'error',
      '-c:v',
      'libvpx-vp9',
      '-i',
      'pipe:0',
      '-frames:v',
      '1',
      '-f',
      'image2pipe',
      '-c:v',
      'png',
      'pipe:1',
    ], {
      stderr: 'pipe',
      stdin: 'pipe',
      stdout: 'pipe',
    })
    await ffmpeg.stdin.write(webm)
    await ffmpeg.stdin.end()
    const [frame, error, exitCode] = await Promise.all([
      new Response(ffmpeg.stdout).arrayBuffer(),
      new Response(ffmpeg.stderr).text(),
      ffmpeg.exited,
    ])
    if (exitCode !== 0)
      throw new Error(`ffmpeg could not read the video sticker: ${error.trim()}`)
    return new Uint8Array(frame)
  }

  const fileContent = async (fileId: string, mimeType: string, name: string): Promise<ReturnType<typeof contentBlock>> => {
    const bytes = await downloadFile(fileId)
    return name === VIDEO_STICKER_NAME
      ? contentBlock(await firstFrame(bytes), 'image/png', 'sticker.png')
      : contentBlock(bytes, mimeType, name)
  }

  const stickerMessage = async (sticker: Sticker): Promise<ReceivedMessage> => {
    const read = readSticker(sticker)
    const text = `[${stickerText(sticker)}]`
    const name = STICKER_NAMES[read.imageMimeType]
    try {
      return {
        content: [
          await fileContent(read.imageFileId, read.imageMimeType, name),
        ],
        media: {
          fileId: read.imageFileId,
          lowFileId: read.imageFileId,
          mimeType: read.imageMimeType,
          name,
        },
        sticker: read,
        text,
      }
    }
    catch (error) {
      return { sticker: read, text: `${text} [${fetchFailure('the sticker', error)}]` }
    }
  }

  const thumbnailMessage = async (description: string, text: string, media: StoredMedia): Promise<ReceivedMessage> => {
    if (media.lowFileId === media.fileId)
      return { media, text }
    try {
      return {
        content: [
          contentBlock(await downloadFile(media.lowFileId), 'image/jpeg', 'thumbnail.jpg'),
        ],
        media,
        text,
      }
    }
    catch (error) {
      return { media, text: `${text} [${fetchFailure(description, error)}]` }
    }
  }

  const animationMessage = async (animation: Animation, caption: string | undefined): Promise<ReceivedMessage> =>
    thumbnailMessage('the GIF', withCaption('[gif]', caption), {
      fileId: animation.file_id,
      lowFileId: animation.thumbnail?.file_id ?? animation.file_id,
      mimeType: animation.mime_type ?? 'video/mp4',
      name: animation.file_name ?? 'animation.mp4',
    })

  const videoMessage = async (mark: string, video: { file_id: string, file_name?: string, mime_type?: string, thumbnail?: PhotoSize }, caption: string | undefined): Promise<ReceivedMessage> =>
    thumbnailMessage('the video', withCaption(mark, caption), {
      fileId: video.file_id,
      lowFileId: video.thumbnail?.file_id ?? video.file_id,
      mimeType: video.mime_type ?? 'video/mp4',
      name: video.file_name ?? 'video.mp4',
    })

  const audioMessage = async (kind: 'audio' | 'voice', audio: AudioMedia, caption: string | undefined): Promise<ReceivedMessage> => {
    const mark = `[${kind} ${durationMark(audio.duration)}]`
    if (audio.file_size !== undefined && audio.file_size > TELEGRAM_FETCH_LIMIT) {
      return {
        text: withCaption(`${mark} [the ${kind} is too large to fetch; Telegram's limit is 20 MB]`, caption),
      }
    }
    const mimeType = audio.mime_type ?? 'audio/ogg'
    const name = kind === 'voice'
      ? 'voice.ogg'
      : `audio.${mimeType.split('/').at(-1) ?? 'mp3'}`
    let bytes: Uint8Array<ArrayBuffer>
    try {
      bytes = await downloadFile(audio.file_id)
    }
    catch (error) {
      return {
        text: withCaption(`${mark} [${fetchFailure(`the ${kind}`, error)}]`, caption),
      }
    }
    return {
      content: [
        contentBlock(bytes, mimeType, name),
      ],
      media: {
        fileId: audio.file_id,
        lowFileId: audio.file_id,
        mimeType,
        name,
      },
      text: withCaption(mark, caption),
    }
  }

  const receivedMessage = async (message: Message): Promise<ReceivedMessage> => {
    const defaultText = message.photo === undefined
      ? messageText(message)
      : withCaption('[photo]', captionOf(message))
    const photos = (message.photo ?? []).filter(photo => typeof photo.file_id === 'string' && photo.file_id !== '')
    const windowPhoto = photos.filter(photo => Math.max(photo.width, photo.height) <= PHOTO_WINDOW_SIDE).at(-1) ?? photos.at(0)
    const fullPhoto = photos.at(-1)
    if (windowPhoto !== undefined && fullPhoto !== undefined) {
      try {
        return {
          content: [
            contentBlock(await downloadFile(fullPhoto.file_id), 'image/jpeg', 'photo.jpg'),
          ],
          media: {
            fileId: fullPhoto.file_id,
            lowFileId: windowPhoto.file_id,
            mimeType: 'image/jpeg',
            name: 'photo.jpg',
          },
          text: defaultText,
        }
      }
      catch (error) {
        return { text: `${defaultText} [${fetchFailure('the photo', error)}]` }
      }
    }
    if (message.sticker !== undefined)
      return stickerMessage(message.sticker)
    const caption = captionOf(message)
    if (message.animation !== undefined)
      return animationMessage(message.animation, caption)
    const video = message.video ?? message.video_note
    const mark = videoMark(message)
    if (video !== undefined && mark !== undefined)
      return videoMessage(mark, video, caption)
    if (message.voice !== undefined)
      return audioMessage('voice', message.voice, caption)
    if (message.audio !== undefined)
      return audioMessage('audio', message.audio, caption)
    const document = message.document
    if (document === undefined)
      return { text: defaultText }
    const name = document.file_name ?? 'file'
    if (document.file_size !== undefined && document.file_size > TELEGRAM_FETCH_LIMIT)
      return { text: `[file: ${name} is too large to fetch; Telegram's limit is 20 MB]` }
    try {
      const bytes = await downloadFile(document.file_id)
      const mimeType = document.mime_type ?? 'application/octet-stream'
      return {
        content: [
          contentBlock(bytes, mimeType, name),
        ],
        media: {
          fileId: document.file_id,
          lowFileId: document.file_id,
          mimeType,
          name,
        },
        text: defaultText,
      }
    }
    catch (error) {
      return { text: `${defaultText} [${fetchFailure(`the file ${name}`, error)}]` }
    }
  }

  const viewParts = async (scene: string, messages: { messageId: number }[]): Promise<CallToolResult['content']> => {
    const parts: CallToolResult['content'] = []
    for (const message of messages) {
      const media = store.messages.getMedia(scene, message.messageId)
      if (media === undefined || !media.mimeType.startsWith('image/'))
        continue
      try {
        parts.push(contentBlock(await downloadFile(media.lowFileId), media.mimeType, media.name))
      }
      catch (error) {
        parts.push({
          text: fetchFailure(`#${message.messageId}: ${media.name}`, error),
          type: 'text',
        })
      }
    }
    return parts
  }

  const stickerContent = async (fileId: string, mimeType: string): Promise<ReturnType<typeof contentBlock>> =>
    fileContent(fileId, mimeType, STICKER_NAMES[mimeType])

  return {
    fileContent,
    receivedMessage,
    stickerContent,
    viewParts,
  }
}

export type Media = ReturnType<typeof createMedia>
