const READ_ONLY = new Set([
  'cd',
  'echo',
  'expr',
  'false',
  'id',
  'ls',
  'pwd',
  'seq',
  'stat',
  'true',
  'uname',
  'wc',
  'which',
  'whoami',
])

const SHELL_SYNTAX = /[&|;<>()`$\n\\]/

export const isReadOnly = (command: string): boolean => {
  if (SHELL_SYNTAX.test(command))
    return false
  const first = command.trim().split(/\s+/).at(0)
  return first !== undefined && READ_ONLY.has(first)
}
