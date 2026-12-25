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

// 40×20 大陆掩码(等距圆柱投影, 每格 9 度): '#' 陆地 / '.' 海洋。
// 由真实地理的经纬度盒运行时生成 —— 旧手绘掩码南极带与大陆位置失真,
// 球面读不出地球; 盒版大陆按地理落位, 是「看得出是地球」的关键
// (掩码源与原型审批版 globe.js 一致)。
const BOXES: Array<[number, number, number, number]> = [
  // 北美: 加拿大/阿拉斯加、美国、墨西哥、格陵兰
  [50, 70, -165, -65], [30, 50, -125, -70], [15, 30, -115, -90], [60, 83, -55, -20],
  // 南美: 北部、巴西隆起、南锥体
  [-10, 10, -80, -60], [-25, -10, -75, -40], [-55, -25, -72, -55],
  // 欧洲
  [36, 70, -10, 40],
  // 非洲: 北非、撒哈拉以南含 Horn、南部
  [20, 37, -18, 35], [-5, 20, -15, 42], [-35, -5, 12, 40],
  // 亚洲: 西伯利亚、中东、中亚、中国、印度、东南亚、群岛、日本
  [40, 75, 40, 179], [15, 40, 35, 65], [30, 50, 65, 135], [8, 30, 68, 90],
  [5, 20, 90, 110], [-10, 5, 95, 140], [30, 45, 130, 145],
  // 大洋洲
  [-10, -40, 113, 154], [-47, -34, 166, 178],
  // 南极带
  [-90, -63, -180, 180],
]
const LAND: string[] = (() => {
  const rows: number[][] = []
  for (let r = 0; r < 20; r++) rows.push(new Array<number>(40).fill(0))
  for (const b of BOXES) {
    for (let lat = b[0]; lat <= b[1]; lat += 1) {
      for (let lon = b[2]; lon <= b[3]; lon += 1) {
        const c = Math.min(39, Math.max(0, Math.floor((lon + 180) / 9)))
        const rr = Math.min(19, Math.max(0, Math.floor((90 - lat) / 9)))
        rows[rr][c] = 1
      }
    }
  }
  return rows.map((r) => r.map((v) => (v ? '#' : '.')).join(''))
})()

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
// 墨色走 --globe-fg 变量 (浅色暖灰 / 深色亮白), 不再直接用 currentColor 近黑;
// 主题切换由 themeObserver 补读, reduced-motion 静态模式补画一帧。
let ink = ''
function readInk() {
  const canvas = canvasEl.value
  if (!canvas) return
  const v = getComputedStyle(document.documentElement).getPropertyValue('--globe-fg').trim()
  ink = v || getComputedStyle(canvas).color
  if (reducedMotion) requestAnimationFrame(() => drawFrame(lastTs))
}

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
  ctx.fillStyle = ink || getComputedStyle(canvas).color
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
  readInk()
  if (reducedMotion) {
    drawFrame(0) // 静态单帧: 信息不变, 只去动效(WCAG 2.3.3)
  } else {
    rafId = requestAnimationFrame(loop)
  }
  // 主题切换改变 currentColor: reduced-motion 静态模式下补画一帧(循环模式自动覆盖)
  themeObserver = new MutationObserver(readInk)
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
