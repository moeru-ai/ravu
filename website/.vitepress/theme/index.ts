import type { Theme } from 'vitepress'
import type { Component } from 'vue'

import { themeContextKey, VoidZeroTheme } from '@voidzero-dev/vitepress-theme'
import { defineAsyncComponent } from 'vue'

import Layout from './Layout.vue'

import './styles.css'

export default {
  ...VoidZeroTheme,
  enhanceApp: (ctx) => {
    ctx.app.provide(themeContextKey, {
      footerBg: '',
      logoAlt: 'RAVU',
      logoDark: '/logo-dark.svg',
      logoLight: '/logo-light.svg',
      monoIcon: '/logo-mono.svg',
    })

    VoidZeroTheme.enhanceApp(ctx)
    ctx.app.component('Home', defineAsyncComponent(async () => import('./Home.vue') as Promise<{ default: Component }>))
  },
  Layout: Layout as Component,
} satisfies Theme
