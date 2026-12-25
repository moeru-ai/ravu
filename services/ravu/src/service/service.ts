import type { Program } from '../plugins'

import process from 'node:process'

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { xdgConfig } from 'xdg-basedir'

export const serviceUnitPath = (): string => join(xdgConfig!, 'systemd', 'user', 'ravu.service')

const quote = (value: string): string => `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%')}"`

const unitText = (program: Program): string => {
  const entries = [
    dirname(program.command),
    ...(process.env.PATH ?? '').split(':').filter(entry => entry !== ''),
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ]
  const searchPath = entries.filter((entry, index) => entries.indexOf(entry) === index).join(':')
  const execStart = [program.command, ...program.args, 'serve'].map(quote).join(' ')
  const home = process.env.RAVU_HOME === undefined || process.env.RAVU_HOME === ''
    ? ''
    : `Environment=${quote(`RAVU_HOME=${resolve(process.env.RAVU_HOME)}`)}\n`
  return `[Unit]
Description=RAVU

[Service]
Type=simple
ExecStart=${execStart}
Environment=${quote(`PATH=${searchPath}`)}
${home}Restart=on-failure

[Install]
WantedBy=default.target
`
}

const systemctl = (...args: string[]): void => {
  const result = Bun.spawnSync(['systemctl', '--user', ...args], { env: process.env })
  if (result.exitCode !== 0) {
    const command = [
      'systemctl',
      '--user',
      ...args,
    ].join(' ')
    const detail = result.stderr.toString().trim()
    const reason = detail === ''
      ? ''
      : `: ${detail}`
    throw new Error(`${command} failed${reason}`)
  }
}

const lingerIsOn = (): boolean => {
  const result = Bun.spawnSync([
    'loginctl',
    'show-user',
    userInfo().username,
    '--property=Linger',
  ], { env: process.env })
  return result.exitCode === 0 && result.stdout.toString().includes('Linger=yes')
}

export const installService = (program: Program, output: { write: (text: string) => unknown } = process.stdout): void => {
  const path = serviceUnitPath()
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, unitText(program))
  systemctl('daemon-reload')
  systemctl('enable', '--now', 'ravu')
  output.write(`installed ${path}\n`)
  output.write('logs: journalctl --user -u ravu\n')
  if (!lingerIsOn()) {
    output.write(`linger is off, so she stops when you log out. run this, with sudo if it is refused:
  loginctl enable-linger ${userInfo().username}\n`)
  }
}

export const uninstallService = (output: { write: (text: string) => unknown } = process.stdout): void => {
  const path = serviceUnitPath()
  if (!existsSync(path)) {
    output.write(`no service at ${path}\n`)
    return
  }
  systemctl('stop', 'ravu')
  systemctl('disable', 'ravu')
  rmSync(path, { force: true })
  systemctl('daemon-reload')
  output.write(`removed ${path}\n`)
}
