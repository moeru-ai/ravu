<script setup lang="ts">
import { useData } from 'vitepress'
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'

const props = withDefaults(defineProps<{
  intensity?: number
}>(), {
  intensity: 1,
})

const { isDark } = useData()
const canvas = useTemplateRef<HTMLCanvasElement>('canvas')

const vertexSource = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`

const fragmentSource = `
precision highp float;
uniform vec2 u_res;
uniform float u_time;
uniform vec2 u_mouse;
uniform float u_dark;
uniform float u_intensity;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    v += a * noise(p);
    p = rot * p * 2.02 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_res.xy;
  float aspect = u_res.x / max(u_res.y, 1.0);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
  vec2 m = (u_mouse - 0.5) * vec2(aspect, 1.0);

  float t = u_time * 0.18;
  float distMouse = length(p - m);
  vec2 pull = (p - m) * exp(-distMouse * 2.4) * 0.22;

  vec2 q = vec2(
    fbm(p * 1.45 + vec2(t, -t * 0.6) + pull),
    fbm(p * 1.45 + vec2(-t * 0.7, t * 0.9) + vec2(5.2, 1.3))
  );

  float f = fbm(p * 1.9 + q * 2.1 + vec2(t * 0.4, -t * 0.3));
  float ridge = smoothstep(0.32, 0.86, f);
  float ribbon = pow(smoothstep(0.42, 0.95, abs(sin((f * 4.5 + p.x * 1.2 - t) * 3.14159))), 3.0);

  vec3 bgDark = vec3(0.067, 0.067, 0.063);
  vec3 bgLight = vec3(0.992, 0.992, 0.988);
  vec3 koiCore = vec3(0.898, 0.302, 0.180);
  vec3 koiGlow = vec3(1.000, 0.592, 0.490);
  vec3 emberDark = vec3(0.224, 0.090, 0.078);
  vec3 blushLight = vec3(0.996, 0.922, 0.906);

  float focus = exp(-length(p - vec2(0.26 * aspect, 0.04)) * 1.05);
  float mask = clamp((ridge * 0.75 + ribbon * 0.45) * (0.45 + focus * 0.85) * u_intensity, 0.0, 1.0);

  vec3 darkCol = mix(bgDark, emberDark, smoothstep(0.08, 0.55, mask));
  darkCol = mix(darkCol, koiCore, smoothstep(0.42, 0.88, mask) * 0.88);
  darkCol = mix(darkCol, koiGlow, ribbon * focus * 0.42 * u_intensity);

  vec3 lightCol = mix(bgLight, blushLight, smoothstep(0.10, 0.52, mask) * 0.92);
  lightCol = mix(lightCol, koiCore, smoothstep(0.50, 0.94, mask) * 0.52);
  lightCol = mix(lightCol, koiGlow, ribbon * focus * 0.25 * u_intensity);

  vec3 col = mix(lightCol, darkCol, u_dark);

  float grain = (hash(gl_FragCoord.xy + fract(u_time)) - 0.5) * 0.025;
  col += grain;

  gl_FragColor = vec4(col, 1.0);
}
`

let raf = 0
let visible = true
let observer: IntersectionObserver | undefined
let resizeObserver: ResizeObserver | undefined
let themeObserver: MutationObserver | undefined
let cleanupPointer: (() => void) | undefined
let renderNow: (() => void) | undefined

const isDarkDom = () => {
  if (typeof document === 'undefined')
    return isDark.value
  const root = document.documentElement
  const forced = root.getAttribute('data-theme')
  if (forced === 'dark')
    return true
  if (forced === 'light')
    return false
  return root.classList.contains('dark') || isDark.value
}

onMounted(() => {
  const el = canvas.value
  if (!el)
    return

  const gl = el.getContext('webgl', { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: false })
  if (!gl)
    return

  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type)
    if (!shader)
      return null
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader)
      return null
    }
    return shader
  }

  const vs = compile(gl.VERTEX_SHADER, vertexSource)
  const fs = compile(gl.FRAGMENT_SHADER, fragmentSource)
  if (!vs || !fs)
    return

  const program = gl.createProgram()
  if (!program)
    return
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    return

  gl.useProgram(program)

  const buffer = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)

  const posLoc = gl.getAttribLocation(program, 'a_pos')
  gl.enableVertexAttribArray(posLoc)
  gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0)

  const uRes = gl.getUniformLocation(program, 'u_res')
  const uTime = gl.getUniformLocation(program, 'u_time')
  const uMouse = gl.getUniformLocation(program, 'u_mouse')
  const uDark = gl.getUniformLocation(program, 'u_dark')
  const uIntensity = gl.getUniformLocation(program, 'u_intensity')

  let targetX = 0.65
  let targetY = 0.52
  let mouseX = 0.65
  let mouseY = 0.52
  let elapsed = 2.4

  const onPointerMove = (event: PointerEvent) => {
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0)
      return
    targetX = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
    targetY = Math.min(1, Math.max(0, 1 - (event.clientY - rect.top) / rect.height))
  }

  window.addEventListener('pointermove', onPointerMove, { passive: true })
  cleanupPointer = () => window.removeEventListener('pointermove', onPointerMove)

  const draw = () => {
    gl.uniform2f(uRes, el.width, el.height)
    gl.uniform1f(uTime, elapsed)
    gl.uniform2f(uMouse, mouseX, mouseY)
    gl.uniform1f(uDark, isDarkDom() ? 1 : 0)
    gl.uniform1f(uIntensity, props.intensity)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  renderNow = draw

  themeObserver = new MutationObserver(() => {
    draw()
  })
  themeObserver.observe(document.documentElement, {
    attributeFilter: ['class', 'data-theme'],
    attributes: true,
  })

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
    const rect = el.getBoundingClientRect()
    el.width = Math.max(1, Math.floor(rect.width * dpr))
    el.height = Math.max(1, Math.floor(rect.height * dpr))
    gl.viewport(0, 0, el.width, el.height)
    draw()
  }

  resize()
  resizeObserver = new ResizeObserver(resize)
  resizeObserver.observe(el)

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (reduced)
    return

  observer = new IntersectionObserver((entries) => {
    visible = entries[0]?.isIntersecting ?? true
  })
  observer.observe(el)

  let last = performance.now()
  const loop = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000)
    last = now
    if (visible) {
      elapsed += dt
      mouseX += (targetX - mouseX) * 0.04
      mouseY += (targetY - mouseY) * 0.04
      draw()
    }
    raf = requestAnimationFrame(loop)
  }

  raf = requestAnimationFrame(loop)
})

watch([isDark, () => props.intensity], () => {
  renderNow?.()
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  cleanupPointer?.()
  observer?.disconnect()
  resizeObserver?.disconnect()
  themeObserver?.disconnect()
})
</script>

<template>
  <canvas
    ref="canvas"
    class="pointer-events-none absolute inset-0 h-full w-full"
    aria-hidden="true"
  />
</template>
