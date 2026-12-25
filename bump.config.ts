import { defineConfig } from 'bumpp'

export default defineConfig({
  all: true,
  execute: 'bun install',
  push: false,
  recursive: true,
})
