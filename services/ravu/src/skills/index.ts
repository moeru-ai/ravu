import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

import { installSkills, listSkills as listInstalledSkills, removeSkills as removeInstalledSkills } from 'skills'

export interface InstalledSkill {
  description: string
  name: string
  path: string
}

const failureText = (failures: readonly { message: string, skill: string }[]): string =>
  failures.map(failure => `${failure.skill}: ${failure.message}`).join('\n')

export const addSkills = async (directory: string, source: string, kind = 'skill', only?: readonly string[]): Promise<string[]> => {
  const resolved = existsSync(source)
    ? resolve(source)
    : source
  const { failed, installed } = await installSkills(resolved, {
    agents: ['universal'],
    cwd: directory,
    mode: 'copy',
    ...(only !== undefined && { skills: only }),
  })
  const names = Array.from(new Set(installed.map(target => target.skill)))
  if (names.length === 0)
    throw new Error(failureText(failed) || `Nothing in ${source} is a ${kind}.`)
  for (const failure of failed)
    console.warn(`[ravu/skills] ${failure.skill}: ${failure.message}`)
  return names
}

export const listSkills = async (directory: string): Promise<InstalledSkill[]> => {
  const { skills } = await listInstalledSkills({
    cwd: directory,
    scope: 'project',
  })
  return skills.map(skill => ({
    description: skill.description,
    name: skill.name,
    path: skill.path,
  }))
}

export const removeSkills = async (directory: string, name: string, kind = 'skill'): Promise<void> => {
  const { failed, notFound } = await removeInstalledSkills([name], { cwd: directory })
  if (notFound.includes(name))
    throw new Error(`No ${kind} named '${name}' is installed.`)
  if (failed.length > 0)
    throw new Error(failureText(failed))
}
