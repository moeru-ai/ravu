import type { DefaultTheme } from 'vitepress'

import llmstxt from 'vitepress-plugin-llms'

import { extendConfig } from '@voidzero-dev/vitepress-theme/config'

const sidebar: DefaultTheme.SidebarItem[] = [
  {
    items: [
      { link: '/introduction', text: 'Introduction' },
      { link: '/getting-started', text: 'Getting started' },
    ],
    text: 'Overview',
  },
  {
    items: [
      { link: '/concepts/characters', text: 'Characters' },
      { link: '/concepts/inner-life', text: 'Inner life' },
      { link: '/concepts/memory', text: 'Memory' },
      { link: '/concepts/skills', text: 'Skills' },
    ],
    text: 'Core Concepts',
  },
  {
    items: [
      { link: '/chat/telegram', text: 'Telegram' },
      { link: '/chat/discord', text: 'Discord' },
      { link: '/chat/slack', text: 'Slack' },
      { link: '/chat/matrix', text: 'Matrix' },
    ],
    text: 'Channels',
  },
  {
    items: [
      { link: '/features/shell', text: 'Shell & guard' },
      { link: '/features/mcp', text: 'MCP servers' },
      { link: '/features/web-search', text: 'Web search' },
      { link: '/features/voice', text: 'Voice' },
      { link: '/features/images', text: 'Images' },
    ],
    text: 'Tools & Capabilities',
  },
  {
    items: [
      { link: '/running/service', text: 'Service & doctor' },
      { link: '/running/backups', text: 'Backups & moving' },
      { link: '/running/troubleshooting', text: 'Troubleshooting' },
    ],
    text: 'Operations',
  },
  {
    items: [
      { link: '/reference/cli', text: 'CLI' },
      { link: '/reference/config', text: 'Configuration' },
      { link: '/reference/plugins', text: 'Plugins' },
      { link: '/reference/providers', text: 'Model providers' },
    ],
    text: 'Reference',
  },
]

export default extendConfig({
  cleanUrls: true,
  description: 'A self-hosted AI companion agent with practical tools and a simulated inner life.',
  head: [
    [
      'link',
      { href: '/favicon.svg', rel: 'icon', type: 'image/svg+xml' },
    ],
  ],
  lang: 'en-US',
  sitemap: { hostname: 'https://ravu.moeru.ai' },
  themeConfig: {
    editLink: {
      pattern: 'https://github.com/moeru-ai/ravu/edit/main/website/:path',
      text: 'Suggest changes to this page',
    },
    nav: [
      { link: '/getting-started', text: 'Getting Started' },
      { link: '/concepts/characters', text: 'Concepts' },
      { link: '/reference/cli', text: 'Reference' },
    ],
    search: { provider: 'local' },
    sidebar,
    socialLinks: [
      { icon: 'github', link: 'https://github.com/moeru-ai/ravu' },
    ],
    variant: 'voidzero',
  },
  title: 'RAVU',
  vite: {
    plugins: [
      llmstxt(),
    ],
  },
})
