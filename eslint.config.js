import { defineConfig } from '@moeru/eslint-config'

export default defineConfig({
  ignores: ['docs/research/**', '**/*.generated.ts', '.scratch/**'],
  oxlint: false,
})
