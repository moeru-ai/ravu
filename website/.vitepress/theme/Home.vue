<script setup lang="ts">
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import Lenis from 'lenis'

import { onBeforeUnmount, onMounted, provide, useTemplateRef } from 'vue'

import KoiShader from './home/KoiShader.vue'
import ScrollNarrative from './home/ScrollNarrative.vue'

const pillars = [
  {
    body: 'Start with the built-in character preset, rename it, or write your own. Supports voice messages, images, and web search.',
    href: '/concepts/characters',
    linkLabel: 'Characters',
    title: 'Your own character',
  },
  {
    body: 'Conversations stay in a local SQLite journal and plain Markdown notes you can read, edit in any text editor, and back up daily.',
    href: '/concepts/memory',
    linkLabel: 'Memory',
    title: 'Readable memory',
  },
  {
    body: 'Turns repeated work into reusable Agent Skills, connects to MCP servers, and runs commands locally, in Docker, or over SSH.',
    href: '/features/shell',
    linkLabel: 'Tools & shell',
    title: 'Skills and tools',
  },
]

const channels = [
  { href: '/chat/telegram', name: 'Telegram', note: 'Direct messages, group pings, voice, stickers' },
  { href: '/chat/discord', name: 'Discord', note: 'Direct messages and allowed servers' },
  { href: '/chat/slack', name: 'Slack', note: 'Workspace channels and direct messages' },
  { href: '/chat/matrix', name: 'Matrix', note: 'Federated homeservers and encrypted rooms' },
]

const heroRoot = useTemplateRef<HTMLElement>('heroRoot')
let lenis: Lenis | undefined
let gsapCtx: gsap.Context | undefined
let tickFn: ((time: number) => void) | undefined

const scrollToTarget = (target: number | string) => {
  if (lenis) {
    lenis.scrollTo(target, {
      duration: 1.2,
      easing: t => Math.min(1, 1.001 - 2 ** (-10 * t)),
    })
    return
  }

  if (typeof target === 'number') {
    window.scrollTo({ behavior: 'smooth', top: target })
    return
  }

  document.querySelector(target)?.scrollIntoView({ behavior: 'smooth' })
}

provide('ravu-scroll-to', scrollToTarget)

const onScrollToDay = (event: MouseEvent) => {
  event.preventDefault()
  scrollToTarget('#a-day')
}

onMounted(() => {
  gsap.registerPlugin(ScrollTrigger)

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches

  if (!reduced) {
    lenis = new Lenis({
      duration: 1.1,
      smoothWheel: true,
    })

    lenis.on('scroll', ScrollTrigger.update)

    tickFn = (time: number) => {
      lenis?.raf(time * 1000)
    }
    gsap.ticker.add(tickFn)
    gsap.ticker.lagSmoothing(0)

    if (heroRoot.value) {
      gsapCtx = gsap.context(() => {
        gsap.from('.hero-line-inner', {
          clearProps: 'transform,opacity',
          duration: 0.95,
          ease: 'power4.out',
          stagger: 0.1,
          yPercent: 110,
        })
        gsap.from('.hero-fade', {
          clearProps: 'transform,opacity',
          delay: 0.25,
          duration: 0.8,
          ease: 'power3.out',
          opacity: 0,
          stagger: 0.08,
          y: 16,
        })
      }, heroRoot.value)
    }
  }
})

onBeforeUnmount(() => {
  gsapCtx?.revert()
  if (tickFn)
    gsap.ticker.remove(tickFn)
  lenis?.destroy()
})
</script>

<template>
  <main class="ravu-home wrapper border-b border-line">
    <section
      ref="heroRoot"
      class="relative flex min-h-[calc(100svh-4rem)] flex-col justify-between overflow-hidden px-5 pt-16 pb-10 md:px-10 md:pt-24 md:pb-12"
    >
      <KoiShader :intensity="1.05" />

      <div class="relative z-10 my-auto py-8 md:py-12">
        <h1 class="m-0 font-heading text-[clamp(4rem,11vw,9.25rem)] font-medium leading-[0.92] tracking-[-0.055em] text-fg">
          <span class="block overflow-hidden">
            <span class="hero-line-inner block">Stays with you.</span>
          </span>
          <span class="block overflow-hidden">
            <span class="hero-line-inner block">Reaches out.</span>
          </span>
          <span class="block overflow-hidden">
            <span class="hero-line-inner block">Gets it done.</span>
          </span>
        </h1>
      </div>

      <div class="relative z-10 flex flex-col justify-between gap-6 border-t border-line/80 pt-7 md:flex-row md:items-end">
        <p class="hero-fade m-0 max-w-xl text-base leading-relaxed text-fg/85 md:text-lg">
          Runs on your computer. Talks on Telegram, Discord, Slack, and Matrix. Remembers what you share, sleeps on its own schedule, and helps with real tasks.
        </p>

        <div class="hero-fade flex shrink-0 flex-wrap items-center gap-3">
          <a class="notched-cta group inline-flex items-center" href="/getting-started">
            <span class="notched-cta-left">Get started</span>
            <span class="notched-cta-right" aria-hidden="true">
              <span class="size-1.5 rounded-full bg-white transition-transform duration-200 group-hover:scale-125" />
            </span>
          </a>
          <a
            class="inline-flex items-center rounded-lg border border-line bg-bg/75 px-4 py-2.5 text-sm font-medium text-fg backdrop-blur-sm transition-colors hover:border-line-strong hover:bg-bg"
            href="#a-day"
            @click="onScrollToDay"
          >
            See a day with RAVU
          </a>
        </div>
      </div>
    </section>

    <ScrollNarrative />

    <section class="relative overflow-hidden border-t border-line bg-koi px-5 py-24 text-white md:px-10 md:py-32">
      <div class="mx-auto max-w-5xl">
        <p class="m-0 font-heading text-[clamp(2.25rem,5.4vw,4.75rem)] font-medium leading-[1.03] tracking-[-0.04em] text-white">
          The model decides what to say. The simulation decides how it feels.
        </p>

        <div class="mt-16 grid gap-10 border-t border-white/25 pt-10 md:grid-cols-3">
          <div>
            <div class="font-heading text-xl font-medium text-white">
              Yours alone
            </div>
            <p class="mt-2.5 mb-0 text-sm leading-relaxed text-white/85">
              No RAVU server, no account, no telemetry. Only the model provider and chat apps you connect see your traffic.
            </p>
          </div>
          <div>
            <div class="font-heading text-xl font-medium text-white">
              Guarded by default
            </div>
            <p class="mt-2.5 mb-0 text-sm leading-relaxed text-white/85">
              Every non-trivial shell command is checked against your recent messages before it runs.
            </p>
          </div>
          <div>
            <div class="font-heading text-xl font-medium text-white">
              Silence is a choice
            </div>
            <p class="mt-2.5 mb-0 text-sm leading-relaxed text-white/85">
              Mood, opinion, needs, and sleep run alongside the model. The agent can reach out first, or stay quiet.
            </p>
          </div>
        </div>
      </div>
    </section>

    <section class="wrapper--ticks relative border-t border-line bg-bg px-5 py-20 md:px-10 md:py-28">
      <div class="grid gap-12 md:grid-cols-3 md:gap-10">
        <article
          v-for="pillar in pillars"
          :key="pillar.title"
          class="flex flex-col justify-between border-t border-line pt-6"
        >
          <div>
            <h2 class="m-0 font-heading text-2xl font-medium tracking-[-0.025em] text-fg md:text-3xl">
              {{ pillar.title }}
            </h2>
            <p class="mt-4 text-base leading-relaxed text-muted">
              {{ pillar.body }}
            </p>
          </div>
          <a
            class="mt-8 inline-flex font-mono text-xs text-koi-text underline-offset-4 hover:underline"
            :href="pillar.href"
          >
            {{ pillar.linkLabel }}
          </a>
        </article>
      </div>
    </section>

    <section class="wrapper--ticks relative border-t border-line bg-bg px-5 py-20 md:px-10 md:py-28">
      <div class="grid gap-12 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:gap-16">
        <div>
          <h2 class="m-0 font-heading text-3xl font-medium tracking-[-0.03em] text-fg md:text-4xl">
            Meet where you already talk.
          </h2>
          <p class="mt-4 text-base leading-relaxed text-muted">
            Use OpenAI, Anthropic, DeepSeek, OpenRouter, a ChatGPT Codex sign-in, or any custom endpoint.
          </p>
          <a
            class="mt-6 inline-flex font-mono text-xs text-koi-text underline-offset-4 hover:underline"
            href="/reference/providers"
          >
            Supported providers
          </a>
        </div>

        <ul class="m-0 list-none divide-y divide-line border-t border-b border-line p-0">
          <li v-for="channel in channels" :key="channel.name">
            <a
              :href="channel.href"
              class="channel-row group flex flex-col justify-between gap-2 py-6 transition-colors sm:flex-row sm:items-baseline"
            >
              <span class="font-heading text-3xl font-medium tracking-[-0.03em] text-fg transition-transform duration-200 group-hover:translate-x-2 group-hover:text-koi-text md:text-4xl">
                {{ channel.name }}
              </span>
              <span class="font-mono text-xs text-muted group-hover:text-fg">
                {{ channel.note }}
              </span>
            </a>
          </li>
        </ul>
      </div>
    </section>

    <section class="wrapper--ticks relative overflow-hidden border-t border-line px-5 py-28 md:px-10 md:py-36">
      <KoiShader :intensity="0.95" />
      <div class="relative z-10 mx-auto max-w-3xl text-center">
        <h2 class="m-0 font-heading text-[clamp(2.5rem,6.5vw,5.5rem)] font-medium leading-[0.98] tracking-[-0.045em] text-fg">
          Bring RAVU home.
        </h2>
        <p class="mx-auto mt-5 max-w-lg text-base leading-relaxed text-fg/80 md:text-lg">
          Preview release with no compatibility guarantees. Runs on Linux and WSL2. Open source under AGPL-3.0.
        </p>
        <div class="mt-10 flex flex-wrap items-center justify-center gap-3">
          <a class="notched-cta group inline-flex items-center" href="/getting-started">
            <span class="notched-cta-left">Get started</span>
            <span class="notched-cta-right" aria-hidden="true">
              <span class="size-1.5 rounded-full bg-white transition-transform duration-200 group-hover:scale-125" />
            </span>
          </a>
          <a
            class="inline-flex items-center rounded-lg border border-line bg-bg/80 px-5 py-2.5 text-sm font-medium text-fg backdrop-blur-sm transition-colors hover:border-line-strong hover:bg-bg"
            href="https://github.com/moeru-ai/ravu"
            rel="noopener noreferrer"
            target="_blank"
          >
            GitHub
          </a>
        </div>
      </div>
    </section>
  </main>
</template>

<style scoped>
.notched-cta {
  text-decoration: none;
}

.notched-cta-left {
  display: inline-flex;
  align-items: center;
  padding: 0.7rem 1.35rem;
  border-radius: 0.5rem 0.25rem 0.25rem 0.5rem;
  background: var(--tomato-9);
  color: #ffffff;
  font-size: 0.9rem;
  font-weight: 500;
  line-height: 1.25rem;
  transition: background-color 180ms ease, transform 180ms ease;
}

.notched-cta-right {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 2.65rem;
  height: 2.65rem;
  margin-left: 2px;
  border-radius: 0.25rem 0.5rem 0.5rem 0.25rem;
  background: var(--tomato-9);
  transition: background-color 180ms ease, transform 180ms ease;
}

.notched-cta:hover .notched-cta-left,
.notched-cta:hover .notched-cta-right {
  background: var(--tomato-10);
}

.notched-cta:hover .notched-cta-right {
  transform: translateX(2px);
}
</style>
