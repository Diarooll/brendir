// Seletor de cor: anel com os tons e, dentro, um triângulo que vai pro branco e pro preto.
const SIZE = 220
const MIDDLE = SIZE / 2
const OUTER = 106, INNER = 86, CORNER = 78
// Cantos do triângulo: cor pura em cima, branco à esquerda, preto à direita.
const CORNERS = [-90, 150, 30].map((deg) => {
  const a = (deg * Math.PI) / 180
  return [MIDDLE + CORNER * Math.cos(a), MIDDLE + CORNER * Math.sin(a)]
})

export const pureHue = (h) => [5, 3, 1].map((n) => {
  const k = (n + h * 6) % 6
  return 1 - Math.max(0, Math.min(1, k, 4 - k))
})
const toHex = (rgb) => '#' + rgb.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('')
export const isColor = (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/.test(value)

/** cor -> { hue, pure, white }, as medidas do anel e do triângulo. */
export function split(hex) {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const [r, g, b] = rgb
  const max = Math.max(...rgb), min = Math.min(...rgb), d = max - min
  let hue = 0
  if (d) hue = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return { hue: hue / 6, pure: d, white: min }
}
export const join = ({ hue, pure, white }) => toHex(pureHue(hue).map((x) => x * pure + white))

/** Pesos de um ponto em relação aos três cantos; fora do triângulo, vai pro ponto mais perto. */
function weights(x, y) {
  const [[ax, ay], [bx, by], [cx, cy]] = CORNERS
  const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
  const a = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d
  const b = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d
  return [a, b, 1 - a - b]
}
function clampToTriangle(x, y) {
  const w = weights(x, y)
  if (w.every((n) => n >= 0)) return w
  let best = null, bestDistance = Infinity
  for (let i = 0; i < 3; i++) {
    const [px, py] = CORNERS[i], [qx, qy] = CORNERS[(i + 1) % 3]
    const t = Math.min(1, Math.max(0, ((x - px) * (qx - px) + (y - py) * (qy - py)) / ((qx - px) ** 2 + (qy - py) ** 2)))
    const distance = Math.hypot(px + t * (qx - px) - x, py + t * (qy - py) - y)
    if (distance < bestDistance) {
      bestDistance = distance
      best = [0, 0, 0]
      best[i] = 1 - t
      best[(i + 1) % 3] = t
    }
  }
  return best
}

export function createColorPicker(canvas, onChange) {
  const scale = Math.min(devicePixelRatio, 2)
  canvas.width = canvas.height = SIZE * scale
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  let value = { hue: 0, pure: 0, white: 1 }
  let dragging = null // 'ring' | 'triangle'

  function draw() {
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    ctx.clearRect(0, 0, SIZE, SIZE)
    const wheel = ctx.createConicGradient(-Math.PI / 2, MIDDLE, MIDDLE)
    for (let i = 0; i <= 12; i++) wheel.addColorStop(i / 12, toHex(pureHue(i / 12)))
    ctx.strokeStyle = wheel
    ctx.lineWidth = OUTER - INNER
    ctx.beginPath()
    ctx.arc(MIDDLE, MIDDLE, (OUTER + INNER) / 2, 0, Math.PI * 2)
    ctx.stroke()

    const hue = pureHue(value.hue)
    const size = canvas.width
    const image = ctx.getImageData(0, 0, size, size)
    const from = Math.floor((MIDDLE - CORNER) * scale), to = Math.ceil((MIDDLE + CORNER) * scale)
    const edge = 1 / (CORNER * 1.5 * scale) // um pixel, pra borda não ficar serrilhada
    for (let y = from; y < to; y++)
      for (let x = from; x < to; x++) {
        const [a, b, c] = weights((x + 0.5) / scale, (y + 0.5) / scale)
        const inside = Math.min(a, b, c) / edge + 0.5
        if (inside <= 0) continue
        const o = (y * size + x) * 4
        for (let k = 0; k < 3; k++) image.data[o + k] = (hue[k] * Math.max(0, a) + Math.max(0, b)) * 255
        image.data[o + 3] = Math.min(1, inside) * 255
      }
    ctx.putImageData(image, 0, 0)

    const angle = value.hue * Math.PI * 2 - Math.PI / 2
    const r = (OUTER + INNER) / 2
    dot(MIDDLE + r * Math.cos(angle), MIDDLE + r * Math.sin(angle), toHex(hue))
    const w = [value.pure, value.white, 1 - value.pure - value.white]
    dot(...[0, 1].map((k) => CORNERS.reduce((n, p, i) => n + p[k] * w[i], 0)), join(value))
  }
  function dot(x, y, color) {
    ctx.beginPath()
    ctx.arc(x, y, 7, 0, Math.PI * 2)
    ctx.fillStyle = color
    ctx.fill()
    ctx.lineWidth = 4
    ctx.strokeStyle = '#1b1c1f'
    ctx.stroke()
    ctx.lineWidth = 2
    ctx.strokeStyle = '#ffffff'
    ctx.stroke()
  }

  function move(e) {
    const box = canvas.getBoundingClientRect()
    const x = ((e.clientX - box.left) / box.width) * SIZE, y = ((e.clientY - box.top) / box.height) * SIZE
    if (!dragging) dragging = Math.hypot(x - MIDDLE, y - MIDDLE) > (INNER + CORNER) / 2 ? 'ring' : 'triangle'
    if (dragging === 'ring') {
      value.hue = (Math.atan2(y - MIDDLE, x - MIDDLE) / (Math.PI * 2) + 1.25) % 1
      // Num cinza o anel não mudaria nada, então já puxa um pouco pra cor.
      if (value.pure < 0.08) value = { hue: value.hue, pure: 0.4, white: 0.4 }
    } else [value.pure, value.white] = clampToTriangle(x, y)
    draw()
    onChange(join(value))
  }
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId)
    dragging = null
    move(e)
  })
  canvas.addEventListener('pointermove', (e) => { if (dragging) move(e) })
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, () => (dragging = null))

  return (hex) => {
    const next = split(hex)
    if (next.pure < 0.004) next.hue = value.hue // cinza não tem tom: mantém o do anel
    value = next
    draw()
  }
}
