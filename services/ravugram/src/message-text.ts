import type { Location, Message, MessageEntity, MessageOrigin, Poll, User } from 'grammy/types'

const EXCERPT_LIMIT = 60

const coordinates = ({ latitude, longitude }: Location): string => `${latitude}, ${longitude}`

const quoted = (text: string): string => JSON.stringify(text)

const person = (user: User): string => `${quoted(user.first_name)} user=${user.id}`

export const durationMark = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`

const excerpt = (text: string): string => {
  const characters = Array.from(text)
  return characters.length > EXCERPT_LIMIT
    ? `${characters.slice(0, EXCERPT_LIMIT).join('')}…`
    : text
}

export const pollText = (poll: Poll): string => {
  const state = poll.is_closed
    ? 'closed poll'
    : 'poll'
  const options = poll.options.map(option => `${quoted(option.text)} ${option.voter_count}`).join(', ')
  return `[${state} ${quoted(poll.question)}: ${options}; ${poll.total_voter_count} voted]`
}

const linked = (text: string, entities: MessageEntity[] | undefined): string => {
  const links = (entities ?? [])
    .filter((entity): entity is MessageEntity.TextLinkMessageEntity => entity.type === 'text_link')
    .sort((a, b) => b.offset - a.offset)
  let result = text
  for (const link of links) {
    const label = result.slice(link.offset, link.offset + link.length)
    result = `${result.slice(0, link.offset)}[${label}](${link.url})${result.slice(link.offset + link.length)}`
  }
  return result
}

export const captionOf = (message: Message): string | undefined => message.caption === undefined
  ? undefined
  : linked(message.caption, message.caption_entities)

export const withCaption = (mark: string, caption: string | undefined): string => caption === undefined
  ? mark
  : `${mark} ${caption}`

export const videoMark = (message: Message): string | undefined => message.video !== undefined
  ? `[video ${durationMark(message.video.duration)}]`
  : message.video_note === undefined
    ? undefined
    : `[video message ${durationMark(message.video_note.duration)}]`

const memberText = (message: Message): string | undefined => {
  const sender = message.from?.id
  const joined = message.new_chat_members
  if (joined !== undefined) {
    return joined.length === 1 && joined[0].id === sender
      ? '[joined the group]'
      : `[added ${joined.map(person).join(', ')}]`
  }
  const left = message.left_chat_member
  if (left !== undefined) {
    return left.id === sender
      ? '[left the group]'
      : `[removed ${person(left)}]`
  }
  return undefined
}

const serviceText = (message: Message): string | undefined => {
  if (message.new_chat_title !== undefined)
    return `[renamed the group to ${quoted(message.new_chat_title)}]`
  if (message.new_chat_photo !== undefined)
    return '[changed the group photo]'
  if (message.delete_chat_photo !== undefined)
    return '[removed the group photo]'
  if (message.pinned_message !== undefined)
    return `[pinned #${message.pinned_message.message_id}]`
  if (message.forum_topic_created !== undefined)
    return `[created the topic ${quoted(message.forum_topic_created.name)}]`
  return memberText(message)
}

const attachmentText = (message: Message): string | undefined => {
  if (message.venue !== undefined)
    return `[venue ${quoted(message.venue.title)} ${quoted(message.venue.address)} ${coordinates(message.venue.location)}]`
  if (message.location !== undefined) {
    const live = message.location.live_period === undefined
      ? ''
      : 'live '
    return `[${live}location ${coordinates(message.location)}]`
  }
  if (message.contact !== undefined) {
    const name = [message.contact.first_name, message.contact.last_name].filter(part => part !== undefined).join(' ')
    return `[contact ${quoted(name)} ${message.contact.phone_number}]`
  }
  if (message.poll !== undefined)
    return pollText(message.poll)
  if (message.dice !== undefined)
    return `[dice ${message.dice.emoji} ${message.dice.value}]`
  if (message.checklist !== undefined) {
    const tasks = message.checklist.tasks.map((task) => {
      const box = task.completion_date === undefined || task.completion_date === 0
        ? '[ ]'
        : '[x]'
      return `${box} ${quoted(task.text)}`
    })
    return `[checklist ${quoted(message.checklist.title)}: ${tasks.join(', ')}]`
  }
  if (message.story !== undefined) {
    const chat = message.story.chat
    return `[story from ${quoted(chat.title ?? chat.first_name ?? chat.username ?? 'a chat')}]`
  }
  if (message.gift !== undefined) {
    const words = message.gift.text === undefined
      ? ''
      : ` ${quoted(message.gift.text)}`
    return `[gift ${message.gift.gift.sticker.emoji ?? ''}${words}]`
  }
  if (message.unique_gift !== undefined)
    return '[gift]'
  if (message.game !== undefined)
    return `[game ${quoted(message.game.title)}]`
  if (message.paid_media !== undefined)
    return withCaption('[paid media]', captionOf(message))
  return serviceText(message)
}

export const messageText = (message: Message): string => {
  if (message.text !== undefined)
    return linked(message.text, message.entities)
  const video = videoMark(message)
  if (video !== undefined)
    return withCaption(video, captionOf(message))
  return attachmentText(message) ?? captionOf(message) ?? '[non-text message]'
}

const originName = (origin: MessageOrigin): string => {
  if (origin.type === 'user')
    return person(origin.sender_user)
  if (origin.type === 'hidden_user')
    return quoted(origin.sender_user_name)
  if (origin.type === 'chat')
    return `${quoted(origin.sender_chat.title ?? 'a chat')} chat=${origin.sender_chat.id}`
  return `${quoted(origin.chat.title ?? 'a channel')} chat=${origin.chat.id}`
}

const replyNote = (message: Message): string | undefined => {
  const quote = message.quote === undefined
    ? undefined
    : `quoting ${quoted(message.quote.text)}`
  const replied = message.reply_to_message
  if (replied !== undefined && replied.forum_topic_created === undefined) {
    const shown = quote ?? quoted(excerpt(messageText(replied)))
    return `[reply to #${replied.message_id}: ${shown}]`
  }
  if (message.external_reply !== undefined) {
    const shown = quote === undefined
      ? ''
      : ` ${quote}`
    return `[reply to a message from ${originName(message.external_reply.origin)}${shown}]`
  }
  if (message.reply_to_story !== undefined)
    return '[reply to a story]'
  return undefined
}

export const withContext = (message: Message, text: string): string => {
  const forward = message.forward_origin === undefined
    ? undefined
    : `[forwarded from ${originName(message.forward_origin)}]`
  return [
    replyNote(message),
    forward,
    text,
  ].filter(part => part !== undefined).join(' ')
}
