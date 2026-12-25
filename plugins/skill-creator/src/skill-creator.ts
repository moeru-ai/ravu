import type { Plugin, PluginModule } from '@ravu/core'
import type { Journal } from '@ravu/journal'

import { commitPaths, IDLE } from '@ravu/core'

export const REVIEW_CALLS = 8
export const SKILL_CREATOR_CAPABILITY = 'ravu/skill-creator'

export const reviewText = (calls: number): string => `Your last turn made ${calls} tool calls. Is anything there worth keeping as a Skill, new or improved? If so, write it at \`skills/<name>/SKILL.md\` as the skill-creator Skill teaches. If not, do nothing.`

export interface SkillCreatorOptions {
  journal: Pick<Journal, 'query'>
  workspace: string
}

export const createSkillCreator = ({ journal, workspace }: SkillCreatorOptions): Plugin => {
  let reviewing = false
  return {
    name: 'ravu/skill-creator',
    setup: async (ravu) => {
      return ravu.on('turn', async (entry) => {
        if (entry.data.phase !== 'end')
          return
        const start = (await journal.query({
          beforeSeq: entry.seq,
          kinds: ['turn'],
          limit: 1,
          order: 'desc',
        })).at(0)
        if (start === undefined)
          return
        commitPaths(workspace, ['skills'], `Turn ${start.seq}: skills`)
        const messages = await journal.query({
          afterSeq: start.seq,
          kinds: ['message'],
        })
        const calls = messages.flatMap((message) => {
          const data = message.data
          return data.role === 'assistant' && typeof data.content !== 'string'
            ? data.content
            : []
        }).filter(part => part.type === 'tool-call' && part.name !== IDLE).length
        if (reviewing) {
          reviewing = false
          return
        }
        if (calls < REVIEW_CALLS)
          return
        reviewing = true
        await ravu.commit([
          {
            data: {
              capability: SKILL_CREATOR_CAPABILITY,
              text: reviewText(calls),
            },
            kind: 'event',
          },
        ])
      })
    },
  }
}

const skillCreatorModule: PluginModule = ({ keys, provide }) => {
  provide('@ravu/plugin-skill-creator', {
    build: ({ dependsOn }) => dependsOn.settings.workspace === undefined
      ? undefined
      : createSkillCreator({
          journal: dependsOn.journal,
          workspace: dependsOn.settings.workspace,
        }),
    dependsOn: {
      journal: keys.journal,
      settings: keys.settings,
    },
  })
}

export default skillCreatorModule
