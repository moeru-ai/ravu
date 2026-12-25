/* eslint-disable @masknet/no-top-level -- the environment must change before the test files load */
import process from 'node:process'

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), 'ravu-test-config-'))
process.env.XDG_DATA_HOME = mkdtempSync(join(tmpdir(), 'ravu-test-data-'))
process.env.CODEX_HOME = mkdtempSync(join(tmpdir(), 'ravu-test-codex-'))
process.env.HOME = mkdtempSync(join(tmpdir(), 'ravu-test-home-'))
