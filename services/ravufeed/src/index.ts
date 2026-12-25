/* eslint-disable @masknet/no-top-level, antfu/no-top-level-await -- this file is a program */
import process from 'node:process'

import { startRavufeed } from './server'

await startRavufeed({
  readOnly: process.argv.includes('--read-only'),
})
