<script setup lang="ts">
import gsap from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'

import { computed, inject, nextTick, onBeforeUnmount, onMounted, reactive, ref, useTemplateRef, watch } from 'vue'

interface FeedItem {
  chapter: number
  divider?: string
  from: 'agent' | 'system' | 'you'
  id: string
  label: string
  text: string
  time: string
}

interface DayChapter {
  clock: string
  connection: number
  detail: string
  headline: string
  id: string
  mood: string
  phase: string
  rest: number
}

const chapters: DayChapter[] = [
  {
    clock: '09:15',
    connection: 22,
    detail: 'Reads local documents, checks the web, and replies in context while mood updates from the exchange.',
    headline: 'Morning message, real answer.',
    id: 'morning',
    mood: 'bright',
    phase: 'Morning',
    rest: 88,
  },
  {
    clock: '14:30',
    connection: 38,
    detail: 'Non-trivial shell commands are checked against your own words before execution, or isolated inside Docker or SSH.',
    headline: 'Tasks on disk, guarded first.',
    id: 'midday',
    mood: 'steady',
    phase: 'Afternoon',
    rest: 64,
  },
  {
    clock: '18:40',
    connection: 84,
    detail: 'When a reminder fires or needs build up, RAVU can start a turn on its own—or stay silent if nothing needs saying.',
    headline: 'Writes first when it matters.',
    id: 'dusk',
    mood: 'light',
    phase: 'Evening',
    rest: 42,
  },
  {
    clock: '02:30',
    connection: 44,
    detail: 'Chooses when to sleep after a full day awake. Deep-sleep dreaming tidies notes into readable Markdown files.',
    headline: 'Sleeps at night, wakes remembering.',
    id: 'night',
    mood: 'calm',
    phase: 'Night',
    rest: 76,
  },
]

const feed: FeedItem[] = [
  {
    chapter: 0,
    divider: '09:14 · Morning',
    from: 'you',
    id: 'm1',
    label: 'You on Telegram',
    text: 'Dropped my Kyoto flight PDF in the folder—can you pull the arrival time and check the weather for Friday?',
    time: '09:14',
  },
  {
    chapter: 0,
    from: 'system',
    id: 'm2',
    label: 'Inner life',
    text: 'Mood shifted to bright. Read PDF and checked Open-Meteo forecast.',
    time: '09:14',
  },
  {
    chapter: 0,
    from: 'agent',
    id: 'm3',
    label: 'RAVU',
    text: 'You land at KIX at 14:25. Friday in Kyoto is 16°C with light rain in the evening—pack a jacket.',
    time: '09:15',
  },
  {
    chapter: 1,
    divider: '14:28 · Afternoon',
    from: 'you',
    id: 'a1',
    label: 'You on Telegram',
    text: 'Clean up my Downloads folder and archive last month\'s receipts.',
    time: '14:28',
  },
  {
    chapter: 1,
    from: 'system',
    id: 'a2',
    label: 'Guard',
    text: 'Checked against your last ten messages. Local sorting allowed; outbound transfers blocked.',
    time: '14:29',
  },
  {
    chapter: 1,
    from: 'agent',
    id: 'a3',
    label: 'RAVU',
    text: 'Sorted 19 receipts into 2026-11/ and left anything ambiguous untouched.',
    time: '14:30',
  },
  {
    chapter: 2,
    divider: '18:39 · Evening',
    from: 'system',
    id: 'e1',
    label: 'Needs',
    text: 'Connection crossed 0.8 after a quiet afternoon. Scheduled a pressure wake.',
    time: '18:39',
  },
  {
    chapter: 2,
    from: 'agent',
    id: 'e2',
    label: 'RAVU',
    text: 'You mentioned booking that ramen spot near Gion before Friday—they still have a 19:30 counter seat open.',
    time: '18:40',
  },
  {
    chapter: 3,
    divider: '23:30 · Night',
    from: 'agent',
    id: 'n1',
    label: 'RAVU',
    text: 'Heading to sleep until 07:30. Message me anytime if something urgent comes up.',
    time: '23:30',
  },
  {
    chapter: 3,
    from: 'system',
    id: 'n2',
    label: 'Sleep',
    text: 'Turns deferred until rested. Owner messages still wake immediately.',
    time: '23:30',
  },
  {
    chapter: 3,
    from: 'system',
    id: 'n3',
    label: 'Dream',
    text: 'Reviewed today\'s journal entries and updated Kyoto trip notes in wiki/.',
    time: '02:30',
  },
]

const initialVisibleCount = 3
const trackRef = useTemplateRef<HTMLElement>('trackRef')
const feedRef = useTemplateRef<HTMLElement>('feedRef')
const progress = ref(0)
const visibleCount = ref(initialVisibleCount)
const scrollDir = ref<1 | -1>(1)
const scrollTo = inject<(target: number | string) => void>('ravu-scroll-to')

const visibleFeed = computed(() => feed.slice(0, visibleCount.value))
const activeIndex = computed(() => visibleFeed.value[visibleFeed.value.length - 1]?.chapter ?? 0)
const active = computed(() => chapters[activeIndex.value]!)
const chapterTransition = computed(() => scrollDir.value >= 0 ? 'chapter-next' : 'chapter-prev')

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

const gauges = reactive({
  connection: chapters[0]!.connection,
  rest: chapters[0]!.rest,
})

watch(active, (next) => {
  if (prefersReducedMotion()) {
    gauges.connection = next.connection
    gauges.rest = next.rest
    return
  }

  gsap.to(gauges, {
    connection: next.connection,
    duration: 0.45,
    ease: 'power2.out',
    overwrite: true,
    rest: next.rest,
  })
})

watch(visibleCount, async (next, prev) => {
  if (next !== prev)
    scrollDir.value = next > prev ? 1 : -1

  await nextTick()
  const el = feedRef.value
  if (!el)
    return

  const targetTop = Math.max(0, el.scrollHeight - el.clientHeight)
  if (prefersReducedMotion()) {
    el.scrollTop = targetTop
    return
  }

  if (next > prev) {
    gsap.to(el, {
      duration: 0.42,
      ease: 'power2.out',
      overwrite: true,
      scrollTop: targetTop,
    })
  }
})

const onRowBeforeEnter = (el: Element) => {
  if (prefersReducedMotion())
    return
  const node = el as HTMLElement
  gsap.killTweensOf(node)
  gsap.set(node, { opacity: 0, scale: 0.985, y: 16 })
}

const onRowEnter = (el: Element, done: () => void) => {
  if (prefersReducedMotion()) {
    done()
    return
  }
  const node = el as HTMLElement
  gsap.to(node, {
    clearProps: 'opacity,transform,height,paddingBottom,overflow,boxSizing',
    duration: 0.38,
    ease: 'power3.out',
    onComplete: done,
    opacity: 1,
    scale: 1,
    y: 0,
  })
}

const onRowLeave = (el: Element, done: () => void) => {
  if (prefersReducedMotion()) {
    done()
    return
  }
  const node = el as HTMLElement
  gsap.killTweensOf(node)
  const height = node.offsetHeight
  gsap.set(node, { boxSizing: 'border-box', height, overflow: 'hidden' })
  gsap.to(node, {
    duration: 0.3,
    ease: 'power2.inOut',
    height: 0,
    onComplete: done,
    opacity: 0,
    paddingBottom: 0,
    y: 12,
  })
}

let st: ScrollTrigger | undefined

const chapterEndCount = [3, 6, 8, 11]

const selectChapter = (index: number) => {
  const targetCount = chapterEndCount[index] ?? feed.length
  visibleCount.value = targetCount
  const ratio = (targetCount - initialVisibleCount) / (feed.length - initialVisibleCount)
  progress.value = ratio

  if (st && scrollTo) {
    const targetY = st.start + (st.end - st.start) * Math.min(0.99, ratio)
    scrollTo(targetY)
  }
}

const width = 600
const height = 132
const pad = 16

const curvePoints = [
  { c: 36, r: 94, x: 0 },
  { c: 22, r: 88, x: 0.16 },
  { c: 42, r: 64, x: 0.44 },
  { c: 84, r: 42, x: 0.7 },
  { c: 46, r: 16, x: 0.85 },
  { c: 44, r: 76, x: 1 },
]

const toX = (t: number) => pad + t * (width - pad * 2)
const toY = (v: number) => height - pad - (v / 100) * (height - pad * 2)

const smoothPath = (key: 'c' | 'r') => {
  const pts = curvePoints.map(p => [toX(p.x), toY(p[key])] as const)
  return pts.reduce((acc, [x, y], i) => {
    if (i === 0)
      return `M ${x} ${y}`
    const [px, py] = pts[i - 1]!
    const cx = (px + x) / 2
    return `${acc} C ${cx} ${py}, ${cx} ${y}, ${x} ${y}`
  }, '')
}

const connectionPath = smoothPath('c')
const restPath = smoothPath('r')
const markerX = computed(() => toX(0.16 + progress.value * 0.84))

onMounted(() => {
  gsap.registerPlugin(ScrollTrigger)

  if (!trackRef.value)
    return

  const remaining = feed.length - initialVisibleCount

  st = ScrollTrigger.create({
    end: 'bottom bottom',
    onUpdate: (self) => {
      progress.value = self.progress
      const count = initialVisibleCount + Math.round(self.progress * remaining)
      visibleCount.value = Math.min(feed.length, Math.max(initialVisibleCount, count))
    },
    start: 'top top',
    trigger: trackRef.value,
  })
})

onBeforeUnmount(() => {
  st?.kill()
  st = undefined
})
</script>

<template>
  <section
    id="a-day"
    ref="trackRef"
    class="wrapper--ticks relative h-[380svh] border-t border-line bg-bg"
  >
    <div class="sticky top-0 flex h-[100svh] flex-col justify-between overflow-hidden px-5 pt-16 pb-6 md:px-10 md:pt-20 md:pb-10">
      <div class="flex items-end justify-between gap-4 border-b border-line pb-4 md:pb-6">
        <div class="min-w-0">
          <Transition :name="chapterTransition" mode="out-in">
            <h2
              :key="active.id"
              class="m-0 max-w-2xl font-heading text-2xl font-medium tracking-[-0.035em] text-fg sm:text-3xl md:text-5xl md:leading-[1.04]"
            >
              {{ active.headline }}
            </h2>
          </Transition>
        </div>

        <Transition :name="chapterTransition" mode="out-in">
          <div
            :key="active.clock"
            class="shrink-0 font-heading text-4xl font-medium tracking-[-0.05em] text-fg tabular-nums sm:text-6xl md:text-[5.5rem] md:leading-none"
          >
            {{ active.clock }}
          </div>
        </Transition>
      </div>

      <div class="grid min-h-0 flex-1 gap-6 py-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] lg:items-center lg:gap-14">
        <div
          ref="feedRef"
          class="chat-feed min-h-0 h-full max-h-[52svh] overflow-y-auto pr-1 lg:max-h-[58svh]"
        >
          <TransitionGroup
            :css="false"
            tag="div"
            class="flex flex-col pt-6 pb-3"
            @before-enter="onRowBeforeEnter"
            @enter="onRowEnter"
            @leave="onRowLeave"
          >
            <div
              v-for="item in visibleFeed"
              :key="item.id"
              class="msg-row pb-3.5"
            >
              <div
                v-if="item.divider"
                class="my-2 flex items-center gap-3 font-mono text-[11px] text-faint"
              >
                <span class="h-px flex-1 bg-line" />
                <span>{{ item.divider }}</span>
                <span class="h-px flex-1 bg-line" />
              </div>

              <div
                v-if="item.from === 'system'"
                class="max-w-xl border-l border-line py-0.5 pl-3 font-mono text-[11px] leading-relaxed text-muted sm:text-xs"
              >
                <span class="mr-2 text-faint">{{ item.label }}</span>
                <span>{{ item.text }}</span>
              </div>

              <div
                v-else
                :class="item.from === 'you' ? 'ml-auto max-w-lg' : 'max-w-xl'"
              >
                <div
                  class="mb-1 flex items-center gap-2 font-mono text-[11px] text-muted"
                  :class="item.from === 'you' ? 'justify-end' : ''"
                >
                  <span>{{ item.label }}</span>
                  <span class="opacity-60">{{ item.time }}</span>
                </div>

                <div
                  class="px-3.5 py-2.5 text-sm leading-relaxed sm:px-4 sm:py-3.5 sm:text-[15px]"
                  :class="item.from === 'you'
                    ? 'rounded-2xl rounded-tr-sm bg-koi text-white'
                    : 'rounded-2xl rounded-tl-sm border border-line bg-bg-soft text-fg'"
                >
                  {{ item.text }}
                </div>
              </div>
            </div>
          </TransitionGroup>
        </div>

        <div class="min-w-0 border-t border-line pt-4 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-10">
          <Transition :name="chapterTransition" mode="out-in">
            <p :key="active.id" class="m-0 hidden text-base leading-relaxed text-muted lg:block">
              {{ active.detail }}
            </p>
          </Transition>

          <div class="grid grid-cols-3 gap-3 lg:mt-8 lg:border-t lg:border-b lg:border-line lg:py-5">
            <div>
              <div class="font-mono text-[11px] text-faint">
                Mood
              </div>
              <div class="mt-0.5 font-heading text-lg font-medium text-fg md:text-xl">
                {{ active.mood }}
              </div>
            </div>
            <div>
              <div class="font-mono text-[11px] text-faint">
                Connection
              </div>
              <div class="mt-0.5 font-heading text-lg font-medium text-koi-text tabular-nums md:text-xl">
                {{ Math.round(gauges.connection) }}%
              </div>
            </div>
            <div>
              <div class="font-mono text-[11px] text-faint">
                Rest
              </div>
              <div class="mt-0.5 font-heading text-lg font-medium text-fg tabular-nums md:text-xl">
                {{ Math.round(gauges.rest) }}%
              </div>
            </div>
          </div>

          <div class="mt-4 hidden lg:block">
            <div class="mb-2 flex items-center justify-between font-mono text-[11px] text-muted">
              <span>Daily rhythm</span>
              <span class="text-koi-text">Connection / Rest</span>
            </div>
            <svg :viewBox="`0 0 ${width} ${height}`" class="h-auto w-full overflow-visible" aria-hidden="true">
              <line :x1="pad" :x2="width - pad" :y1="toY(80)" :y2="toY(80)" stroke="var(--tomato-7)" stroke-dasharray="3 4" />
              <path :d="restPath" fill="none" stroke="var(--sand-9)" stroke-width="1.5" stroke-dasharray="3 3" />
              <path :d="connectionPath" fill="none" stroke="var(--tomato-9)" stroke-width="2.5" />
              <line :x1="markerX" :x2="markerX" :y1="pad" :y2="height - pad" stroke="var(--tomato-9)" stroke-width="1.5" />
              <circle :cx="markerX" :cy="toY(gauges.connection)" r="4.5" fill="var(--tomato-9)" stroke="var(--sand-1)" stroke-width="2" />
            </svg>
          </div>
        </div>
      </div>

      <div class="grid grid-cols-4 border-t border-line pt-3" role="tablist" aria-label="Chapters in a day with RAVU">
        <button
          v-for="(item, index) in chapters"
          :key="item.id"
          type="button"
          role="tab"
          :aria-selected="activeIndex === index"
          class="cursor-pointer border-t-2 pt-2 pr-2 text-left transition-colors"
          :class="activeIndex === index ? 'border-koi text-fg' : 'border-transparent text-muted hover:text-fg'"
          @click="selectChapter(index)"
        >
          <div class="font-mono text-[11px] tabular-nums sm:text-xs" :class="activeIndex === index ? 'text-koi-text' : 'text-faint'">
            {{ item.clock }}
          </div>
          <div class="mt-0.5 text-xs font-medium sm:text-sm">
            {{ item.phase }}
          </div>
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.chat-feed {
  scrollbar-width: none;
  mask-image: linear-gradient(to bottom, transparent 0%, #000 10%, #000 100%);
  -webkit-mask-image: linear-gradient(to bottom, transparent 0%, #000 10%, #000 100%);
}

.chat-feed::-webkit-scrollbar {
  display: none;
}

.chapter-next-enter-active,
.chapter-next-leave-active,
.chapter-prev-enter-active,
.chapter-prev-leave-active {
  transition: opacity 240ms ease, transform 260ms cubic-bezier(0.22, 1, 0.36, 1);
}

.chapter-next-enter-from,
.chapter-prev-leave-to {
  opacity: 0;
  transform: translateY(8px);
}

.chapter-next-leave-to,
.chapter-prev-enter-from {
  opacity: 0;
  transform: translateY(-8px);
}

@media (prefers-reduced-motion: reduce) {
  .chapter-next-enter-active,
  .chapter-next-leave-active,
  .chapter-prev-enter-active,
  .chapter-prev-leave-active {
    transition: none;
  }
}
</style>
