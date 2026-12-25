import type { ModelConfig, RavuHome } from '@ravu/ravu/internal'
import type { LanguageModel, Message } from '@xsai/text'

import type { GroupMember } from './scenario'

import { join } from 'node:path'

import { errorMessageFrom } from '@moeru/std/error'
import { createLanguageModel, expandValue, readFileConfig, resolveModelReference, serverSearch } from '@ravu/ravu/internal'
import { createResilientModel, resilientFetch } from '@ravu/resilience'
import { generateText, maxSteps } from '@xsai/text'

export const HER_NAME = 'RAVU'

export interface ChatLine {
  at: number
  from: 'her' | 'owner'
  text: string
}

export interface GroupLine {
  at: number
  speaker: string
  text: string
}

export interface GroupReply {
  from: string
  text: string
}

export interface OwnerModelOptions {
  environment: Record<string, string | undefined>
  fallback: ModelConfig
  home: RavuHome
  reference?: string
  secrets: Set<string>
}

export const createOwnerModel = ({ environment, fallback, home, reference, secrets }: OwnerModelOptions): LanguageModel => {
  const config = reference === undefined
    ? fallback
    : expandValue(resolveModelReference(reference, readFileConfig(join(home.config, 'config.toml')).model_providers), {
      configHome: home.config,
      environment,
      home: home.data,
      secrets,
    }) as ModelConfig
  return createResilientModel({
    model: createLanguageModel(config, resilientFetch, serverSearch(config), home.config),
  })
}

export interface GroupOptions {
  chat: readonly GroupLine[]
  group: { members: readonly GroupMember[], title: string }
  time: string
}

export interface OwnerGroupOptions {
  away?: { from: string, to: string }
  chat: readonly GroupLine[]
  group: { members: readonly GroupMember[], title: string }
  name: string
  persona: string
  time: string
}

export interface OwnerOptions {
  away?: { from: string, to: string }
  chat: readonly ChatLine[]
  name: string
  persona: string
  time: string
}

const NO_REPLY = 'NONE'
const OTHERS_TIMEOUT_MS = 120_000
const STAGE_DIRECTION = /^(?:[(（][^)）]*[)）]|no response\.?)$/i
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]/g

const generate = async (model: LanguageModel, label: string, instructions: string, prompt: string): Promise<string | undefined> => {
  try {
    const result = await generateText(model, {
      input: [
        { content: instructions, role: 'system' },
        { content: prompt, role: 'user' },
      ] as Message[],
      signal: AbortSignal.timeout(OTHERS_TIMEOUT_MS),
      stopWhen: maxSteps(1),
    })
    const text = result.text.replace(INVISIBLE, '').trim()
    return text === '' || text === NO_REPLY
      ? undefined
      : text
  }
  catch (error) {
    console.warn(`[ravusim] ${label} failed:`, errorMessageFrom(error))
    return undefined
  }
}

const situationOf = (time: string, name: string, away: undefined | { from: string, to: string }): string => away === undefined
  ? `It is ${time}.`
  : `It is ${time}, and ${name} was away from ${away.from} until ${away.to}.`

export const askOwner = async (model: LanguageModel, { away, chat, name, persona, time }: OwnerOptions): Promise<string | undefined> => {
  const transcript = chat.map((line) => {
    const speaker = line.from === 'owner'
      ? name
      : HER_NAME
    return `${speaker}: ${line.text}`
  }).join('\n')
  const instructions = [
    `You are ${name} in a chat with RAVU, an AI companion who belongs with you. ${persona}`,
    `Answer as ${name} with one short message, or with exactly ${NO_REPLY} when ${name} would not write.`,
  ].join('\n\n')
  const text = await generate(model, 'the owner model', instructions, `${situationOf(time, name, away)} The chat so far:\n\n${transcript}`)
  return text === undefined || STAGE_DIRECTION.test(text)
    ? undefined
    : text
}

export const askOwnerInGroup = async (model: LanguageModel, { away, chat, group, name, persona, time }: OwnerGroupOptions): Promise<string | undefined> => {
  const transcript = chat.map(line => `${line.speaker}: ${line.text}`).join('\n')
  const others = group.members.map(member => member.name)
  const company = others.length === 0
    ? 'with RAVU, an AI companion who belongs with you'
    : `with RAVU, an AI companion who belongs with you, and ${others.join(', ')}`
  const instructions = [
    `You are ${name} in the group chat "${group.title}" ${company}. ${persona}`,
    `Answer as ${name} with one short message, or with exactly ${NO_REPLY} when ${name} would not write.`,
  ].join('\n\n')
  const text = await generate(model, 'the owner model', instructions, `${situationOf(time, name, away)} The group chat so far:\n\n${transcript}`)
  return text === undefined || STAGE_DIRECTION.test(text)
    ? undefined
    : text
}

export const askGroupMembers = async (model: LanguageModel, { chat, group, time }: GroupOptions): Promise<GroupReply[]> => {
  if (group.members.length === 0)
    return []
  const roster = group.members.map(member => `${member.name}: ${member.persona}`).join('\n')
  const instructions = [
    `You write the members of the group chat "${group.title}" where RAVU, an AI companion, is also a member. Each member has a persona:`,
    roster,
    'They have their own lives and are often busy. RAVU is one member among them, not the centre of the chat: they answer RAVU only when it says something that concerns them, and a thread usually ends after a few lines. Most of the time nobody writes.',
    `Write the messages those members would now send, one per line as \`Name: text\`. Use only the names above, at most 3 lines. Write exactly ${NO_REPLY} if no member would write.`,
  ].join('\n\n')
  const transcript = chat.map(line => `${line.speaker}: ${line.text}`).join('\n')
  const text = await generate(model, 'the group member model', instructions, `It is ${time}. The group chat so far:\n\n${transcript}`)
  if (text === undefined)
    return []
  const names = new Set(group.members.map(member => member.name))
  const lines: GroupReply[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    if (lines.length >= 3)
      break
    const line = rawLine.trim()
    const colon = line.search(/[:：]/)
    if (colon <= 0)
      continue
    const from = line.slice(0, colon).trim()
    const content = line.slice(colon + 1).trim()
    if (!names.has(from) || content === '' || STAGE_DIRECTION.test(content))
      continue
    lines.push({ from, text: content })
  }
  return lines
}
