<template>
  <canvas
    ref="canvasEl"
    class="pixel-globe"
    :style="canvasStyle"
    aria-hidden="true"
  ></canvas>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

const props = withDefaults(
  defineProps<{
    /** 画布逻辑尺寸 (px) */
    size?: number
    /** 转速倍率: 1 = 待机慢转, >1 = agent 处理中(流式/思考时加速, 平台「活」的信号) */
    speed?: number
  }>(),
  { size: 18, speed: 1 }
)

const canvasEl = ref<HTMLCanvasElement | null>(null)

const canvasStyle = computed(() => ({
  width: `${props.size}px`,
  height: `${props.size}px`,
}))

// 40×20 大陆掩码(等距圆柱投影): '#' 陆地 / '.' 海洋。
// 球面用 Fibonacci 格采样, 按采样点经纬度反查掩码决定陆/海 ——
// 这是「看得出是地球」的关键: 轮廓来自真实大陆分布而非随机噪声。
const LAND = [
  '.............#####......................',
  '.########...####..........##########....',
  '###.......####........###.....#####.....',
  '.########............#####....#######...',
  '..#######.............#####....########.',
  '...######..............####....#######..',
  '....####................###..........##.',
  '......########........######............',
  '.......##.##..........######............',
  '........####..........#######....##.....',
  '.........#####........######............',
  '.........####.........#####.............',
  '..........###.........####.....#####....',
  '..........##..........###......#####....',
  '..........#............##.......####....',
  '........................#...............',
  '........................................',
  '........................................',
  '............###........###.......###....',
  '........................................',
]

type Pt = [number, number, number, number] // x, y, z, isLand

function makePts(n: number): Pt[] {
  const golden = Math.PI * (3 - Math.sqrt(5))
  const out: Pt[] = []
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / (n - 1)) * 2
    const r = Math.sqrt(1 - y * y)
    const t = golden * i
    const x = Math.cos(t) * r
    const z = Math.sin(t) * r
    const lat = (Math.asin(y) * 180) / Math.PI
    const lon = (Math.atan2(z, x) * 180) / Math.PI
    const col = Math.min(39, Math.max(0, Math.floor((lon + 180) / 9)))
    const row = Math.min(19, Math.max(0, Math.floor((90 - lat) / 9)))
    out.push([x, y, z, LAND[row] && LAND[row][col] === '#' ? 1 : 0])
  }
  return out
}

let rafId = 0
let angle = 0
let lastTs = 0
let points: Pt[] = []
let dpr = 1
let reducedMotion = false
let themeObserver: MutationObserver | null = null

function drawFrame(ts: number) {
  const canvas = canvasEl.value
  if (!canvas) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const s = props.size
  // 呼吸: 半径 ±2% 缓慢起伏 —— 静置时也有生命感, 幅度小到不打扰阅读
  const breath = reducedMotion ? 1 : 1 + 0.02 * Math.sin(ts * 0.0012)
  const radius = s * 0.42 * breath
  // 像素量化格: 坐标吸附到 q 的整数倍, 方块边缘才「像素化」而不是模糊
  const q = Math.max(1, Math.round(s / 26))
  const cosA = Math.cos(angle)
  const sinA = Math.sin(angle)
  const cosT = Math.cos(0.35)
  const sinT = Math.sin(0.35)
  // 墨色跟随 currentColor: 浅主题黑块 / 深主题白块自动成立
  ctx.fillStyle = getComputedStyle(canvas).color
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, s, s)
  for (const p of points) {
    // 绕 Y 轴自转 + 0.35rad 倾角(地轴倾斜, 地球仪的经典视角)
    const x = p[0] * cosA + p[2] * sinA
    const z = -p[0] * sinA + p[2] * cosA
    const y2 = p[1] * cosT - z * sinT
    const z2 = p[1] * sinT + z * cosT
    if (z2 <= 0) continue // 背面剔除
    const sx = Math.round((s / 2 + x * radius) / q) * q
    const sy = Math.round((s / 2 - y2 * radius) / q) * q
    if (p[3]) {
      // 陆地: 深度越近块越大越实(0.3+z2*0.7), 形成球面体积感
      const blockSize = Math.max(1, Math.round(s * 0.05 * (0.55 + z2 * 0.75)))
      ctx.globalAlpha = 0.3 + z2 * 0.7
      ctx.fillRect(sx - blockSize / 2, sy - blockSize / 2, blockSize, blockSize)
    } else {
      // 海洋: 极淡点阵(alpha .13), 只交代球体轮廓, 不抢陆地注意力
      ctx.globalAlpha = 0.13
      ctx.fillRect(sx - 0.5, sy - 0.5, Math.max(1, q * 0.6), Math.max(1, q * 0.6))
    }
  }
  ctx.globalAlpha = 1
}

function loop(ts: number) {
  const dt = Math.min(50, ts - lastTs || 16)
  lastTs = ts
  if (!reducedMotion) angle += dt * 0.0005 * props.speed
  drawFrame(ts)
  rafId = requestAnimationFrame(loop)
}

onMounted(() => {
  const canvas = canvasEl.value
  if (!canvas) return
  dpr = Math.min(2, window.devicePixelRatio || 1)
  canvas.width = props.size * dpr
  canvas.height = props.size * dpr
  points = makePts(props.size <= 32 ? 150 : 900)
  reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (reducedMotion) {
    drawFrame(0) // 静态单帧: 信息不变, 只去动效(WCAG 2.3.3)
  } else {
    rafId = requestAnimationFrame(loop)
  }
  // 主题切换改变 currentColor: reduced-motion 静态模式下补画一帧(循环模式自动覆盖)
  themeObserver = new MutationObserver(() => {
    if (reducedMotion) requestAnimationFrame(() => drawFrame(lastTs))
  })
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  })
})

onBeforeUnmount(() => {
  if (rafId) cancelAnimationFrame(rafId)
  if (themeObserver) themeObserver.disconnect()
})
</script>

<style scoped>
.pixel-globe {
  display: block;
}
</style>
