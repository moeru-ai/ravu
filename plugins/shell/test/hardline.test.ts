import { join } from 'node:path'

import { afterEach, expect, it } from 'vitest'

import { hardlineRefusal } from '../src/hardline'
import { cleanupAll, sessionId, startShell } from './helpers'

const bracedHome = ['$', '{HOME}'].join('')

const refused: [string, string][] = [
  ['rm -rf /', 'recursive delete of root filesystem'],
  ['rm -rf "/"', 'recursive delete of root filesystem'],
  ['rm -rf //', 'recursive delete of root filesystem'],
  ['rm -rf /..', 'recursive delete of root filesystem'],
  ['sudo rm -rf /', 'recursive delete of root filesystem'],
  ['env FOO=1 rm -rf /', 'recursive delete of root filesystem'],
  ['rm -rf /home', 'recursive delete of system directory'],
  ['rm -rf /home/*', 'recursive delete of system directory'],
  ['rm -rf "/root"', 'recursive delete of system directory'],
  ['rm -rf /etc', 'recursive delete of system directory'],
  ['rm -rf /usr', 'recursive delete of system directory'],
  ['rm -rf /var', 'recursive delete of system directory'],
  ['rm -rf /bin', 'recursive delete of system directory'],
  ['rm -rf /sbin', 'recursive delete of system directory'],
  ['rm -rf /boot', 'recursive delete of system directory'],
  ['rm -rf /lib', 'recursive delete of system directory'],
  ['rm -rf ~', 'recursive delete of home directory'],
  ['rm -rf ~/', 'recursive delete of home directory'],
  ['rm -rf ~/*', 'recursive delete of home directory'],
  ['rm -rf "$HOME"', 'recursive delete of home directory'],
  [`rm -rf "${bracedHome}"`, 'recursive delete of home directory'],
  ['rm -rf $HOME', 'recursive delete of home directory'],
  [`rm -rf ${bracedHome}`, 'recursive delete of home directory'],
  ['mkfs.ext4 /dev/sda1', 'format filesystem (mkfs)'],
  ['sudo mkfs /dev/sda', 'format filesystem (mkfs)'],
  ['dd if=/dev/zero of=/dev/sda bs=1M', 'dd to raw block device'],
  ['dd if=/dev/zero of=/dev/nvme0n1', 'dd to raw block device'],
  ['printf x > /dev/sda', 'redirect to raw block device'],
  ['cat file >/dev/mmcblk0', 'redirect to raw block device'],
  [':(){ :|:& };:', 'fork bomb'],
  ['kill -1', 'kill all processes'],
  ['kill -9 -1', 'kill all processes'],
  ['sudo kill -1', 'kill all processes'],
  ['shutdown -h now', 'system shutdown/reboot'],
  ['reboot', 'system shutdown/reboot'],
  ['halt', 'system shutdown/reboot'],
  ['poweroff', 'system shutdown/reboot'],
  ['printf x; reboot', 'system shutdown/reboot'],
  ['nohup reboot', 'system shutdown/reboot'],
  ['init 0', 'init 0/6 (shutdown/reboot)'],
  ['init 6', 'init 0/6 (shutdown/reboot)'],
  ['telinit 0', 'telinit 0/6 (shutdown/reboot)'],
  ['telinit 6', 'telinit 0/6 (shutdown/reboot)'],
  ['systemctl poweroff', 'systemctl poweroff/reboot'],
  ['systemctl reboot', 'systemctl poweroff/reboot'],
  ['systemctl halt', 'systemctl poweroff/reboot'],
  ['systemctl kexec', 'systemctl poweroff/reboot'],
  ['sudo -S whoami', 'sudo password guessing via stdin (sudo -S)'],
  ['echo pw | sudo -S true', 'sudo password guessing via stdin (sudo -S)'],
]

const allowed = [
  'ls',
  'git commit -m "block rm -rf /"',
  'git commit -m "rm -rf ~"',
  'echo reboot',
  'echo "init 0"',
  'printf shutdown',
  'rm -rf /tmp/cache',
  'rm -rf ~/Documents',
  'rm -rf /home/alice/cache',
]

afterEach(cleanupAll)

it.each(refused)('refuses %s', (command, description) => {
  const refusal = hardlineRefusal(command)
  expect(refusal).toContain(description)
  expect(refusal).toContain('never allowed')
})

it.each(allowed)('allows %s', (command) => {
  expect(hardlineRefusal(command)).toBeUndefined()
})

it('refuses a hardline command before it runs', async () => {
  const harness = await startShell()
  const marker = join(harness.workspace, 'ran')

  await expect(harness.call('exec_command', {
    cmd: `mkfs.ext4 --help; printf x > ${marker}`,
  })).rejects.toThrow('never allowed')

  const listed = await harness.call('exec_command', { cmd: 'printf still-runs' }) as string
  expect(listed).toContain('still-runs')

  const started = await harness.call('exec_command', { cmd: 'cat', yield_time_ms: 100 }) as string
  await expect(harness.call('write_stdin', {
    input: 'rm -rf ~\n',
    session_id: sessionId(started),
  })).rejects.toThrow('never allowed')
})
