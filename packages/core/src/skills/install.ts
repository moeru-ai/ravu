import type { Manifests } from '../host/keys'

import { cpSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { z } from 'zod'

import { parseSkill, readSkills } from './catalog'

const skillsFieldSchema = z.array(z.string())

export const installSkills = (manifests: Manifests, workspace: string | undefined, configHome: string | undefined): void => {
  const contributed = Object.entries(manifests).flatMap(([name, manifest]) => {
    if (manifest.skills === undefined)
      return []
    const parsed = skillsFieldSchema.safeParse(manifest.skills)
    if (!parsed.success)
      throw new Error(`Invalid skills in the manifest of '${name}':\n${z.prettifyError(parsed.error)}`)
    return parsed.data
  })
  if (workspace === undefined) {
    if (contributed.length > 0)
      console.warn('Skipping plugin skills because the workspace plugin is disabled.')
    return
  }
  const dotRavu = join(workspace, '.ravu')
  if (lstatSync(dotRavu, { throwIfNoEntry: false })?.isDirectory() === false)
    rmSync(dotRavu)
  const skills = join(dotRavu, 'skills')
  rmSync(skills, { force: true, recursive: true })
  mkdirSync(skills, { recursive: true })
  for (const path of contributed) {
    const source = resolve(path)
    const skill = parseSkill(readFileSync(join(source, 'SKILL.md'), 'utf8'), source)
    const target = join(skills, skill.name)
    rmSync(target, { force: true, recursive: true })
    cpSync(source, target, { recursive: true })
  }
  if (configHome === undefined)
    return
  for (const skill of readSkills(join(configHome, '.agents', 'skills'))) {
    rmSync(join(skills, skill.name), { force: true, recursive: true })
    cpSync(skill.folder, join(skills, skill.name), { recursive: true })
  }
}
