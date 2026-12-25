const commandPosition = String.raw`(?:^|[;&|\n\x60]|\$\()\s*(?:sudo\s+(?:-[^\s]+\s+)*)?(?:env\s+(?:\w+=\S*\s+)*)?(?:(?:exec|nohup|setsid|time)\s+)*\s*`
const pathTail = String.raw`(?:\s|$|[)\x60;|&])`
const rmPath = (path: string): string => String.raw`(?:["'](?:${path})["']|(?:${path})${pathTail})`
const rmPrefix = `${commandPosition}${String.raw`rm\s+(-[^\s]*\s+)*`}`
const systemDirs = String.raw`/home|/home/\*|/root|/root/\*|/etc|/etc/\*|/usr|/usr/\*|/var|/var/\*|/bin|/bin/\*|/sbin|/sbin/\*|/boot|/boot/\*|/lib|/lib/\*`

const patterns = Object.entries({
  'dd to raw block device': String.raw`\bdd\b[^\n]*\bof=/dev/(sd|nvme|hd|mmcblk|vd|xvd)[a-z0-9]*`,
  'fork bomb': String.raw`:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:`,
  'format filesystem (mkfs)': String.raw`\bmkfs(\.[a-z0-9]+)?\b`,
  'init 0/6 (shutdown/reboot)': `${commandPosition}${String.raw`init\s+[06]\b`}`,
  'kill all processes': String.raw`\bkill\s+(-[^\s]+\s+)*-1\b`,
  'recursive delete of home directory': `${rmPrefix}${rmPath(String.raw`(?:~|\$\{?HOME\}?)(?:/?|/\*)?`)}`,
  'recursive delete of root filesystem': `${rmPrefix}${rmPath(String.raw`/(?:(?:\.\.?)?/)*(?:\.\.?)?\**|/ \*`)}`,
  'recursive delete of system directory': `${rmPrefix}${rmPath(systemDirs)}`,
  'redirect to raw block device': String.raw`>\s*/dev/(sd|nvme|hd|mmcblk|vd|xvd)[a-z0-9]*\b`,
  'sudo password guessing via stdin (sudo -S)': String.raw`(?:^|[;&|\x60\n]|&&|\|\||\$\()\s*sudo\s+-S\b`,
  'systemctl poweroff/reboot': `${commandPosition}${String.raw`systemctl\s+(poweroff|reboot|halt|kexec)\b`}`,
  'system shutdown/reboot': `${commandPosition}${String.raw`(shutdown|reboot|halt|poweroff)\b`}`,
  'telinit 0/6 (shutdown/reboot)': `${commandPosition}${String.raw`telinit\s+[06]\b`}`,
}).map(([description, source]) => ({
  description,
  pattern: new RegExp(source, 'i'),
}))

export const hardlineRefusal = (command: string): string | undefined => {
  for (const { description, pattern } of patterns) {
    if (pattern.test(command))
      return `Refused: ${description}. This command is never allowed, even with the guard plugin off; do not rephrase it.`
  }
  return undefined
}
