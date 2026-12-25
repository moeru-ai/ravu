import type { Bot } from 'grammy'
import type { CallbackQuery, Message, MessageEntity, MessageReactionUpdated, Update } from 'grammy/types'

import type { RavugramConfig } from './config'
import type { Media } from './media'
import type { RavugramStore } from './store'
import type { EventName } from './store/events'

import { stderr } from 'node:process'

import { errorMessageFrom } from '@moeru/std/error'
import { GrammyError } from 'grammy'

import { messageText, pollText, withContext } from './message-text'
import { reactionToken } from './render'
import { chatScene, messageScene, sceneId } from './scene'

interface ReceiverOptions {
  api: Bot['api']
  botId: number
  botUsername: string | undefined
  config: RavugramConfig
  media: Media
  store: RavugramStore
}

interface UpdateLoopOptions {
  api: Bot['api']
  config: RavugramConfig
  media: Media
  store: RavugramStore
}

const STRANGER_WINDOW_MS = 60_000
const MEMBERSHIP_TTL_MS = 60_000

const pollUpdates = async (api: Bot['api'], offset: number | undefined) => {
  while (true) {
    try {
      return await api.getUpdates({
        ...(offset !== undefined && { offset }),
        allowed_updates: [
          'message',
          'edited_message',
          'callback_query',
          'my_chat_member',
          'message_reaction',
          'poll',
        ],
        timeout: 30,
      })
    }
    catch (error) {
      if (error instanceof GrammyError && (error.error_code === 401 || error.error_code === 404))
        throw error
      await Bun.sleep(1000)
    }
  }
}

const chatTypeOf = (type: string): 'group' | 'private' | undefined =>
  type === 'private'
    ? 'private'
    : type === 'group' || type === 'supergroup'
      ? 'group'
      : undefined

export const createReceiver = ({ api, botId, botUsername, config, media, store }: ReceiverOptions) => {
  const strangerPings = new Map<number, number[]>()

  const memberships = new Map<number, { at: number, member: boolean }>()

  const sharesAllowedGroup = async (userId: number): Promise<boolean> => {
    const known = memberships.get(userId)
    if (known !== undefined && Date.now() - known.at < MEMBERSHIP_TTL_MS)
      return known.member
    let member = false
    for (const groupId of config.allowGroupIds) {
      const found = await api.getChatMember(groupId, userId).catch(() => undefined)
      if (found?.status === 'member' || found?.status === 'administrator' || found?.status === 'creator' || (found?.status === 'restricted' && found.is_member)) {
        member = true
        break
      }
    }
    memberships.set(userId, {
      at: Date.now(),
      member,
    })
    return member
  }

  const isAllowed = async (senderId: number, chatType: 'group' | 'private'): Promise<boolean> => {
    if (senderId === config.ownerUserId)
      return true
    if (config.blockUserIds.includes(senderId))
      return false
    if (config.allowGroupMembers && (chatType === 'group' || await sharesAllowedGroup(senderId)))
      return !store.boundaries.isBlocked(senderId)
    if (config.allowUserIds !== undefined)
      return config.allowUserIds.includes(senderId)
    if (store.boundaries.isBlocked(senderId))
      return false
    return config.blockUserIds.length > 0
  }

  const throttled = (senderId: number): boolean => {
    if (senderId === config.ownerUserId || config.allowUserIds?.includes(senderId) === true)
      return false
    const now = Date.now()
    const recent = (strangerPings.get(senderId) ?? []).filter(at => now - at < STRANGER_WINDOW_MS)
    if (recent.length >= config.strangerPingsPerMinute) {
      strangerPings.set(senderId, recent)
      return true
    }
    recent.push(now)
    strangerPings.set(senderId, recent)
    return false
  }

  const mentionsHer = (text: string | undefined, entities: MessageEntity[] | undefined): boolean => {
    for (const entity of entities ?? []) {
      if (entity.type === 'text_mention' && entity.user.id === botId)
        return true
      if (entity.type === 'mention'
        && botUsername !== undefined
        && text?.slice(entity.offset, entity.offset + entity.length).toLowerCase() === `@${botUsername}`.toLowerCase()) {
        return true
      }
    }
    return false
  }

  const isPing = (message: Message): boolean => {
    if (message.reply_to_message?.from?.id === botId)
      return true
    if (mentionsHer(message.text, message.entities) || mentionsHer(message.caption, message.caption_entities))
      return true
    return [message.text, message.caption].some(text => text !== undefined
      && config.groupPingNames.some(name => name !== '' && text.toLowerCase().includes(name.toLowerCase())))
  }

  const leave = async (chatId: number): Promise<void> => {
    try {
      await api.leaveChat(chatId)
    }
    catch (error) {
      stderr.write(`ravugram: cannot leave chat ${chatId}: ${errorMessageFrom(error)}\n`)
    }
  }

  const isOpenScene = (scene: string): boolean => {
    const open = store.chats.getOpenScene()
    return open !== undefined && sceneId(open) === scene
  }

  const deliveryOf = ({ chatId, chatType, message, scene, senderId }: { chatId: number, chatType: 'group' | 'private', message: Message, scene: string, senderId: number }): { eventName: EventName, push: boolean, quiet: boolean } => {
    const quiet = (chatType === 'group' && !isOpenScene(scene)) || store.boundaries.isMuted(chatId)
    if (!quiet)
      return { eventName: 'message', push: true, quiet: false }
    if (chatType === 'group') {
      if (isPing(message))
        return { eventName: 'message', push: !throttled(senderId), quiet: true }
      if (store.boundaries.isFollowed(chatId))
        return { eventName: 'preview', push: !throttled(senderId), quiet: true }
    }
    return { eventName: 'message', push: false, quiet: true }
  }

  const recordReaction = async (reaction: MessageReactionUpdated, chatType: 'group' | 'private', nextUpdateId: number): Promise<void> => {
    const actor = reaction.user
    if (actor !== undefined && !actor.is_bot && await isAllowed(actor.id, chatType)) {
      store.reactions.setReactions(chatScene({ chatId: reaction.chat.id }), reaction.message_id, {
        id: actor.id,
        name: actor.first_name,
      }, reaction.new_reaction.map(reactionToken))
    }
    store.advanceUpdate(nextUpdateId)
  }

  const tappedLabel = (query: CallbackQuery): string => {
    const keyboard = query.message !== undefined && 'reply_markup' in query.message
      ? query.message.reply_markup?.inline_keyboard ?? []
      : []
    const button = keyboard.flat().find(button => 'callback_data' in button && button.callback_data === query.data)
    return button?.text ?? query.data ?? ''
  }

  const recordTap = async (query: CallbackQuery, nextUpdateId: number): Promise<void> => {
    await api.answerCallbackQuery(query.id).catch((error: unknown) => {
      stderr.write(`ravugram: cannot answer a button tap: ${errorMessageFrom(error)}\n`)
    })
    const chatType = query.message === undefined
      ? undefined
      : chatTypeOf(query.message.chat.type)
    const sender = query.from
    if (query.message === undefined || chatType === undefined || sender.is_bot || !await isAllowed(sender.id, chatType)) {
      store.advanceUpdate(nextUpdateId)
      return
    }
    const scene = sceneId(query.message.date === 0
      ? { chatId: query.message.chat.id }
      : messageScene(query.message))
    const quiet = (chatType === 'group' && !isOpenScene(scene)) || store.boundaries.isMuted(query.message.chat.id)
    store.messages.recordTap({
      messageId: query.message.message_id,
      scene,
      senderId: sender.id,
      senderName: sender.first_name,
      sentAt: Date.now(),
      text: `[tapped ${JSON.stringify(tappedLabel(query))}]`,
    }, { push: !quiet || (chatType === 'group' && !throttled(sender.id)), quiet }, nextUpdateId)
  }

  const handle = async (update: Update, nextUpdateId: number): Promise<void> => {
    if (update.callback_query !== undefined) {
      await recordTap(update.callback_query, nextUpdateId)
      return
    }
    if (update.poll !== undefined) {
      store.messages.updatePoll(update.poll.id, pollText(update.poll))
      store.advanceUpdate(nextUpdateId)
      return
    }
    const message = update.message ?? update.edited_message
    const chat = message?.chat ?? update.my_chat_member?.chat ?? update.message_reaction?.chat
    if (chat === undefined) {
      store.advanceUpdate(nextUpdateId)
      return
    }
    const chatType = chatTypeOf(chat.type)
    if (chatType === undefined) {
      store.advanceUpdate(nextUpdateId)
      return
    }
    if (chatType === 'group' && !config.allowGroupIds.includes(chat.id)) {
      await leave(chat.id)
      store.advanceUpdate(nextUpdateId)
      return
    }
    const reaction = update.message_reaction
    if (reaction !== undefined) {
      await recordReaction(reaction, chatType, nextUpdateId)
      return
    }
    if (message === undefined) {
      store.advanceUpdate(nextUpdateId)
      return
    }
    const sender = message.from
    if (sender == null || sender.is_bot || !await isAllowed(sender.id, chatType)) {
      store.advanceUpdate(nextUpdateId)
      return
    }
    const scene = sceneId(messageScene(message))
    const senderId = sender.id
    const { eventName, push, quiet } = deliveryOf({
      chatId: chat.id,
      chatType,
      message,
      scene,
      senderId,
    })
    const senderName = sender.first_name
    const sentAt = message.date * 1000
    if (update.edited_message !== undefined) {
      store.messages.recordEdit({
        messageId: message.message_id,
        scene,
        senderId,
        senderName,
        sentAt,
        text: withContext(message, messageText(message)),
      }, { eventName, push, quiet }, nextUpdateId)
      return
    }
    const received = await media.receivedMessage(message)
    store.messages.recordMessage({
      ...(received.content !== undefined && { content: received.content }),
      ...(received.media !== undefined && { media: received.media }),
      ...(received.sticker !== undefined && { sticker: received.sticker }),
      ...(message.media_group_id !== undefined && { mediaGroupId: message.media_group_id }),
      messageId: message.message_id,
      ...(message.reply_to_message !== undefined && { replyToId: message.reply_to_message.message_id }),
      scene,
      senderId,
      senderName,
      sentAt,
      text: withContext(message, received.text),
    }, { eventName, push, quiet }, nextUpdateId)
  }

  return { handle }
}

export const runUpdates = async ({ api, config, media, store }: UpdateLoopOptions): Promise<void> => {
  const me = await api.getMe()
  const receiver = createReceiver({
    api,
    botId: me.id,
    botUsername: me.username,
    config,
    media,
    store,
  })
  let offset = store.getUpdateId()
  while (true) {
    const updates = await pollUpdates(api, offset)
    for (const update of updates) {
      offset = update.update_id + 1
      await receiver.handle(update, offset)
    }
  }
}
