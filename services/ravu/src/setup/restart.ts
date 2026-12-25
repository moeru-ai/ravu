import type { SetupTerminal } from '@ravu/setup'

import type { RavuHome } from '../config'

import { log } from '@clack/prompts'

import { runningPid } from '../service'

export const warnIfRunning = (home: RavuHome, terminal: SetupTerminal, what: string): void => {
  const pid = runningPid(home.data)
  if (pid !== undefined)
    log.warn(`She is running as process ${pid}. Restart her to use the new ${what}.`, { output: terminal.output })
}
