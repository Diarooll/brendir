// Cabeças prontas. Cada uma é descrita por medidas (crânio, focinho, orelhas...) e
// construída com formas que se fundem suavemente, viradas pra frente (+z).
import { extract, FUR, polish } from './remesh.js'

const mix = (a, b, t) => a + (b - a) * t
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

// ---------- formas: devolvem a distância aproximada (x já vem sem sinal) ----------
const ball = ([cx, cy, cz], [rx, ry, rz]) => (x, y, z) => {
  const a = (x - cx) / rx, b = (y - cy) / ry, c = (z - cz) / rz
  const k = Math.hypot(a, b, c)
  return k < 1e-6 ? -Math.min(rx, ry, rz) : (k * (k - 1)) / Math.hypot(a / rx, b / ry, c / rz)
}
/** Cone arredondado de a até b; wide alarga na horizontal. */
const cone = (a, b, ra, rb, wide = 1) => {
  const [ax, ay, az] = [a[0] / wide, a[1], a[2]]
  const dx = b[0] / wide - ax, dy = b[1] - ay, dz = b[2] - az
  const l2 = dx * dx + dy * dy + dz * dz
  return (x, y, z) => {
    const px = x / wide - ax, py = y - ay, pz = z - az
    const t = clamp((px * dx + py * dy + pz * dz) / l2)
    return Math.hypot(px - dx * t, py - dy * t, pz - dz * t) - mix(ra, rb, t)
  }
}
/** Vários cones em sequência: chifres, sobrancelhas, linha da boca. */
const path = (points, ra, rb) => {
  const n = points.length - 1
  const parts = points.slice(1).map((p, i) => cone(points[i], p, mix(ra, rb, i / n), mix(ra, rb, (i + 1) / n)))
  return (x, y, z) => Math.min(...parts.map((f) => f(x, y, z)))
}
const PROFILES = {
  pointed: (t) => (t < 0.18 ? 0.9 + t * 0.55 : Math.pow(clamp((1 - t) / 0.82), 0.82)),
  round: (t) => Math.sqrt(clamp(1 - ((t - 0.42) / 0.58) ** 2)),
  long: (t) => Math.pow(clamp(1 - Math.abs((t - 0.52) / 0.5) ** 2.6), 0.55) * 0.95 + (t < 0.4 ? (0.4 - t) * 0.35 : 0),
  floppy: (t) => Math.pow(clamp(1 - Math.abs((t - 0.54) / 0.47) ** 2.4), 0.5) * 0.85 + 0.02,
}
/** Orelha: folha fina da base até a ponta, com a frente virada pra "front". */
const leaf = (base, tip, width, thick, front, profile) => {
  const u = tip.map((n, i) => n - base[i])
  const length = Math.hypot(...u)
  for (let i = 0; i < 3; i++) u[i] /= length
  const dot = front.reduce((n, f, i) => n + f * u[i], 0)
  const f = front.map((n, i) => n - u[i] * dot)
  const fl = Math.hypot(...f)
  for (let i = 0; i < 3; i++) f[i] /= fl
  const s = [u[1] * f[2] - u[2] * f[1], u[2] * f[0] - u[0] * f[2], u[0] * f[1] - u[1] * f[0]]
  const shape = PROFILES[profile], ratio = width / thick
  return (x, y, z) => {
    const px = x - base[0], py = y - base[1], pz = z - base[2]
    const t = (px * u[0] + py * u[1] + pz * u[2]) / length
    const a = px * s[0] + py * s[1] + pz * s[2]
    const b = (px * f[0] + py * f[1] + pz * f[2]) * ratio
    const q = Math.hypot(a, b) + 1e-6
    const side = (q - width * shape(clamp(t))) / Math.hypot(a / q, (b * ratio) / q)
    return Math.max(side, (t - 1) * length, ((profile === 'floppy' ? 0 : -0.2) - t) * length)
  }
}
const join = (a, b, k) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k
  return Math.min(a, b) - h * h * k * 0.25
}
const carve = (a, b, k) => -join(-a, b, k)

// ---------- montagem ----------
function assemble(d) {
  const { skull, muzzle: m, cheek, ear, eye } = d
  const add = [] // { tag, f, k } somados em ordem
  const cut = []
  const put = (tag, f, k = 0.12) => add.push({ tag, f, k })
  const base = (x, y, z) => {
    let v = Infinity
    for (const p of add) v = v === Infinity ? p.f(x, y, z) : join(v, p.f(x, y, z), p.k)
    return v
  }
  /** Anda de frente pra trás até encostar na superfície. */
  const front = (x, y) => {
    let z = 3
    for (let i = 0; i < 200; i++) {
      const v = base(x, y, z)
      if (v < 0.002) return z
      z -= Math.max(0.004, v * 0.6)
      if (z < -1) return 0
    }
    return z
  }

  put('skull', ball([0, 0.05, -0.05], skull))
  put('cheek', ball([cheek.x, cheek.y, cheek.z], [cheek.r, cheek.r * 0.95, cheek.r]), 0.3)
  const tip = skull[2] * 0.7 + m.length
  const root = Math.min(skull[2] * 0.45, tip - m.end - 0.32) // focinho curto precisa começar mais pra trás
  put('muzzle', cone([0, m.y, root], [0, m.y - m.drop, tip - m.end], m.start, m.end, m.wide), 0.28)
  put('muzzle', ball([m.end * 0.52 * m.wide, m.y - m.drop - m.end * 0.12, tip - m.end * 0.95], [m.end * 0.78, m.end * 0.72, m.end * 0.85]), 0.12)
  put('jaw', cone([0, m.y - m.start * 0.55, root], [0, m.y - m.drop - m.end * 0.85, tip - m.end * 1.35], m.start * 0.62, m.end * 0.6, m.wide), 0.1)
  put('brow', path([[0.07, eye.y + eye.r * 1.25, skull[2] * 0.82], [eye.x + eye.r * 0.7, eye.y + eye.r * (1.5 + eye.slant), skull[2] * 0.62]], 0.1, 0.07), 0.22)

  // Tufos da bochecha.
  for (let i = 0; i < (d.tufts ?? 0); i++) {
    const y = cheek.y + 0.16 - i * 0.2
    const x = skull[0] * 0.78
    put('cheek', cone([x, y, -0.02], [x + (d.tuftSize ?? 0.3), y - 0.2 - i * 0.05, -0.14], 0.17, 0.015), 0.1)
  }
  if (d.mane) {
    for (let i = 0; i < 11; i++) {
      const a = mix(-1.45, 1.5, i / 10)
      const [cx, cy] = [Math.cos(a), Math.sin(a)]
      put('mane', cone([cx * 0.72, cy * 0.78, -0.35], [cx * (1.12 + (i % 2) * 0.12), cy * (1.2 + (i % 2) * 0.1), -0.5], 0.3, 0.05), 0.14)
    }
  }
  const e = ear
  if (e) {
    const from = [e.x, e.y, e.z ?? -0.12]
    const to = [e.x + e.out, e.y + e.length * (e.down ? -1 : 1), (e.z ?? -0.12) + (e.back ?? -0.08)]
    const face = [e.turn ?? 0.35, 0, 1]
    put('ear', leaf(from, to, e.width, e.thick ?? 0.075, face, e.kind), 0.1)
    if (!e.down) {
      const inward = (p) => p.map((n, i) => n + [face[0] * 0.055, 0, 0.06][i])
      const inside = to.map((n, i) => mix(from[i], n, 0.86))
      cut.push({ tag: 'inner', f: leaf(inward(from), inward(inside), e.width * 0.66, (e.thick ?? 0.075) * 0.75, face, e.kind), k: 0.03 })
    }
    if (e.tuft) put('ear', cone(to, [to[0] + 0.03, to[1] + e.tuft, to[2] - 0.03], 0.035, 0.008), 0.05)
  }
  for (const h of d.horns ?? []) put('horn', path(h.points, h.from, h.to), 0.06)
  for (const s of d.spikes ?? []) put('horn', cone(s[0], s[1], s[2], 0.012), 0.07)

  // Olho: cavidade e globo, encostados na superfície.
  const ez = front(eye.x, eye.y)
  cut.push({ tag: 'eye', f: ball([eye.x, eye.y, ez + eye.r * 0.35], [eye.r * 1.25, eye.r * 1.02, eye.r * 0.95]), k: 0.07 })
  const globe = ball([eye.x, eye.y, ez - eye.r * 0.62], [eye.r * 1.02, eye.r, eye.r])
  // Boca: desce do nariz e abre pros lados.
  const my = m.y - m.drop - m.end * 0.42, mw = m.end * m.wide
  const lip = [[0, my + m.end * 0.42], [0, my], [mw * 0.4, my - m.end * 0.2], [mw * 0.8, my - m.end * 0.05]]
  cut.push({ tag: 'mouth', f: path(lip.map(([x, y]) => [x, y, front(x, y)]), 0.024, 0.02), k: 0.03 })
  const ny = m.y - m.drop + m.end * 0.5
  const nw = m.end * (m.nose ?? 0.42)
  const nose = ball([0, ny, front(0, ny) - nw * 0.1], [nw * 1.15, nw * 0.78, nw * 0.75])

  const field = (x, y, z) => {
    x = Math.abs(x)
    let v = base(x, y, z)
    for (const c of cut) v = carve(v, c.f(x, y, z), c.k)
    v = Math.min(v, globe(x, y, z))
    return join(v, nose(x, y, z), 0.02)
  }
  /** Que parte da cabeça é este ponto. */
  const tagAt = (x, y, z) => {
    x = Math.abs(x)
    if (nose(x, y, z) < 0.012) return 'nose'
    if (globe(x, y, z) < 0.012) return 'eye'
    for (const c of cut) if (c.f(x, y, z) < 0.012) return c.tag
    let tag = '', best = Infinity
    for (const p of add) {
      const v = p.f(x, y, z)
      if (v < best) {
        best = v
        tag = p.tag
      }
    }
    return tag
  }
  const depth = Object.fromEntries(cut.map((c) => [c.tag, (x, y, z) => c.f(Math.abs(x), y, z)]))
  return { field, tagAt, mouth: depth.mouth, inner: depth.inner, eye: [eye.x, eye.y, eye.r], muzzleTip: tip }
}

/** Mede o campo só perto da superfície: blocos longe dela são pulados. */
function sample(f, reach, h) {
  const half = Math.ceil(reach.x / h) + 2
  const nx = half * 2, ny = Math.ceil((reach.y1 - reach.y0) / h) + 4, nz = Math.ceil((reach.z1 - reach.z0) / h) + 4
  const ox = (0.5 - half) * h, oy = reach.y0 - 2 * h, oz = reach.z0 - 2 * h
  const field = new Float32Array(nx * ny * nz).fill(1)
  const B = 6
  for (let k = 0; k < nz; k += B)
    for (let j = 0; j < ny; j += B)
      for (let i = half; i < nx; i += B) {
        const middle = f(ox + (i + B / 2) * h, oy + (j + B / 2) * h, oz + (k + B / 2) * h)
        const far = Math.abs(middle) * 0.45 > B * h
        for (let c = k; c < Math.min(k + B, nz); c++)
          for (let b = j; b < Math.min(j + B, ny); b++)
            for (let a = i; a < Math.min(i + B, nx); a++) {
              const v = far ? middle : f(ox + a * h, oy + b * h, oz + c * h) || 1e-7
              const o = (c * ny + b) * nx
              field[o + a] = field[o + nx - 1 - a] = v // os dois lados são iguais
            }
      }
  return { field, nx, ny, nz, ox, oy, oz, h }
}

// ---------- pelagem ----------
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
function paint(d, head, positions, withFur) {
  const coat = Object.fromEntries(Object.entries(d.coat).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, rgb(v)]))
  const { base, light = base, dark = base } = coat
  const iris = coat.iris ?? rgb('#c98f33'), horn = coat.horn ?? rgb('#d9ccb0')
  const [white, black, pink] = ['#f4f1ea', '#1d1819', '#4a2f30'].map(rgb)
  const pattern = d.coat.pattern
  const { muzzle: m, eye, cheek, skull } = d
  const count = positions.length / 3
  const fur = new Float32Array(count * FUR)
  const blend = (c, to, k) => c.map((n, i) => mix(n, to[i], clamp(k)))
  for (let v = 0; v < count; v++) {
    const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2]
    const ax = Math.abs(x)
    const tag = head.tagAt(x, y, z)
    let color = base
    let amount = 0.8
    const wave = 0.05 * Math.sin(ax * 17) + 0.04 * Math.sin(y * 21 + z * 9)
    const snout = smooth(skull[2] * 0.75, head.muzzleTip * 0.92, z)
    const eyeAway = Math.hypot(ax - eye.x, (y - eye.y) * 1.1)

    // Barriga da cor clara: focinho por baixo e bochechas.
    color = blend(color, light, smooth(0.1, -0.12, y - (m.y + 0.02 + snout * 0.06) + wave - ax * 0.12))
    if (pattern === 'mask') color = blend(color, light, smooth(0.2, 0.02, Math.abs(ax - eye.x * 0.95) - 0.12 + wave) * smooth(eye.y + 0.42, eye.y + 0.2, y) * smooth(0.25, 0.5, z))
    if (pattern === 'points') color = blend(color, dark, smooth(0.62, 0.3, Math.hypot(x, y - m.y - 0.05) + wave) * smooth(0.3, 0.6, z))
    if (pattern === 'blaze') color = blend(color, light, smooth(0.16, 0.07, ax + wave * 0.6 + smooth(0.2, 0.9, y) * 0.08) * smooth(-0.2, 0.3, z))
    if (pattern === 'patches') color = blend(color, dark, smooth(eye.r * 2.3, eye.r * 1.9, Math.hypot((ax - eye.x - 0.03) * 1.1, y - eye.y + 0.05) + wave * 0.5) * smooth(0, 0.3, z))
    if (pattern === 'stripes') {
      const lines = Math.sin((y * 1.0 + ax * 0.45 + z * 0.15) * 19 + Math.sin(ax * 7) * 0.8)
      const where = smooth(0.12, 0.35, ax + smooth(0.25, 0.6, y)) * (1 - snout)
      color = blend(color, dark, smooth(0.35, 0.6, lines) * where)
    }
    if (pattern === 'spots') {
      const spots = Math.sin(ax * 24 + Math.sin(y * 9) * 1.5) * Math.sin(y * 23 + z * 13)
      color = blend(color, dark, smooth(0.5, 0.72, spots) * (1 - snout) * 0.8)
    }
    if (d.coat.eyeline) color = blend(color, dark, smooth(eye.r * 1.75, eye.r * 1.3, eyeAway) * smooth(0.1, 0.3, z))

    if (tag === 'ear') {
      const e = d.ear
      const t = clamp((e.down ? e.y - y : y - e.y) / e.length)
      color = blend(pattern === 'patches' || pattern === 'points' ? dark : base, dark, e.down ? smooth(0, 0.3, t) : smooth(0.45, 0.8, t))
      amount = 0.4
    }
    if (tag === 'inner') {
      // Clareia aos poucos, pra borda não ficar serrilhada.
      color = blend(pattern === 'patches' || pattern === 'points' ? dark : base, light, smooth(0.012, -0.015, head.inner(x, y, z)))
      amount = 0.35
    }
    if (tag === 'mane') {
      color = blend(base, dark, 0.75 + wave * 3)
      amount = 1.6
    }
    if (tag === 'cheek' || (cheek && ax > skull[0] * 0.7 && y < 0.2)) amount = Math.max(amount, 1.1)
    amount *= mix(1, 0.28, snout)
    amount *= smooth(eye.r * 1.0, eye.r * 1.9, eyeAway) * 0.85 + 0.15
    amount *= d.coat.amount ?? 1
    amount *= smooth(0.01, 0.1, head.mouth(x, y, z)) // o pelo não tapa a boca
    if (tag === 'nose' || tag === 'eye' || tag === 'horn' || tag === 'mouth') amount = 0
    if (d.coat.crest) amount = tag === 'nose' || tag === 'eye' || tag === 'horn' ? 0 : smooth(0.35, 0.1, ax) * smooth(0.45, 0.75, y) * 1.7 + (tag === 'cheek' ? smooth(0.55, 0.75, ax) * 1.4 : 0)

    // O pelo sai do focinho e vai pra trás e pra baixo; na orelha, sobe até a ponta.
    let dir = [x * 0.9, y * 0.55 - 0.25, -0.75]
    if (tag === 'ear' || tag === 'inner') dir = [Math.sign(x) * d.ear.out, d.ear.down ? -1 : 1, -0.1]
    if (tag === 'mane') dir = [x, y - 0.15, -0.35]
    const l = Math.hypot(...dir) || 1
    if (tag === 'nose') color = black
    if (tag === 'mouth') color = pink
    if (tag === 'horn') color = horn
    if (tag === 'eye') {
      const r = Math.hypot(ax - eye.x, y - eye.y) / eye.r
      color = r < 0.36 ? black : r < 0.72 ? iris : r < 0.8 ? black : white
      if (Math.hypot(ax - eye.x - Math.sign(x) * -0.2 * eye.r, y - eye.y - 0.24 * eye.r) < 0.13 * eye.r) color = white
    }
    fur.set([withFur ? amount : 0, dir[0] / l, dir[1] / l, dir[2] / l, ...color, 1], v * FUR)
  }
  return fur
}

// ---------- os 24 modelos ----------
const canine = {
  skull: [0.74, 0.7, 0.72], muzzle: { length: 0.62, start: 0.36, end: 0.17, y: -0.2, drop: 0.08, wide: 1.05 },
  cheek: { x: 0.42, y: -0.18, z: 0.16, r: 0.36 }, eye: { x: 0.3, y: 0.12, r: 0.115, slant: 0.7 }, tufts: 2,
  ear: { kind: 'pointed', x: 0.42, y: 0.52, length: 0.72, width: 0.25, out: 0.14 },
}
const feline = {
  skull: [0.78, 0.7, 0.7], muzzle: { length: 0.2, start: 0.33, end: 0.19, y: -0.22, drop: 0.03, wide: 1.25, nose: 0.34 },
  cheek: { x: 0.46, y: -0.2, z: 0.14, r: 0.35 }, eye: { x: 0.31, y: 0.08, r: 0.145, slant: 0.55 }, tufts: 1, tuftSize: 0.2,
  ear: { kind: 'pointed', x: 0.46, y: 0.5, length: 0.52, width: 0.27, out: 0.14 },
}
const bear = {
  skull: [0.82, 0.76, 0.74], muzzle: { length: 0.32, start: 0.36, end: 0.23, y: -0.22, drop: 0.04, wide: 1.12, nose: 0.46 },
  cheek: { x: 0.44, y: -0.22, z: 0.12, r: 0.4 }, eye: { x: 0.3, y: 0.1, r: 0.095, slant: 0.2 },
  ear: { kind: 'round', x: 0.5, y: 0.5, length: 0.4, width: 0.24, out: 0.16, thick: 0.1 },
}
const rabbit = {
  skull: [0.66, 0.68, 0.7], muzzle: { length: 0.22, start: 0.34, end: 0.2, y: -0.2, drop: 0.05, wide: 1.15, nose: 0.3 },
  cheek: { x: 0.38, y: -0.22, z: 0.16, r: 0.35 }, eye: { x: 0.36, y: 0.1, r: 0.14, slant: 0.15 },
  ear: { kind: 'long', x: 0.24, y: 0.55, length: 1.3, width: 0.2, out: 0.16, back: -0.22 },
}
const dragon = {
  skull: [0.68, 0.62, 0.76], muzzle: { length: 0.7, start: 0.37, end: 0.21, y: -0.16, drop: 0.08, wide: 1.2, nose: 0.36 },
  cheek: { x: 0.4, y: -0.14, z: 0.12, r: 0.34 }, eye: { x: 0.33, y: 0.16, r: 0.12, slant: 1 },
  ear: { kind: 'pointed', x: 0.56, y: 0.22, length: 0.34, width: 0.17, out: 0.52, back: -0.3 },
}
/** Junta as medidas da família com as do modelo. */
const make = (family, change) => {
  const out = { ...family, ...change }
  for (const key of ['muzzle', 'cheek', 'eye', 'ear']) if (change[key]) out[key] = { ...family[key], ...change[key] }
  return out
}

export const HEADS = {
  'raposa-vermelha': { group: 'Raposa', name: 'Vermelha', ...make(canine, { skull: [0.7, 0.64, 0.68], muzzle: { length: 0.66, end: 0.125, start: 0.31 }, ear: { length: 0.8, width: 0.27 }, tufts: 3, tuftSize: 0.36, coat: { base: '#d2682a', light: '#f3e9dc', dark: '#33231d' } }) },
  'raposa-artica': { group: 'Raposa', name: 'Ártica', ...make(canine, { skull: [0.76, 0.7, 0.7], muzzle: { length: 0.44, end: 0.135, start: 0.32 }, ear: { length: 0.48, width: 0.22, x: 0.44 }, tufts: 3, tuftSize: 0.28, coat: { base: '#eef1f4', light: '#ffffff', dark: '#d5dbe2', iris: '#8a6236', amount: 1.25 } }) },
  'raposa-feneco': { group: 'Raposa', name: 'Feneco', ...make(canine, { skull: [0.68, 0.62, 0.64], muzzle: { length: 0.42, end: 0.11, start: 0.28 }, eye: { r: 0.145, x: 0.31, slant: 0.4 }, ear: { length: 1.25, width: 0.4, x: 0.42, y: 0.4, out: 0.42 }, tufts: 2, coat: { base: '#e2bd88', light: '#fbf1e0', dark: '#a87a4b' } }) },
  'lobo-cinzento': { group: 'Lobo', name: 'Cinzento', ...make(canine, { muzzle: { end: 0.185, length: 0.66 }, tufts: 3, coat: { base: '#7d8087', light: '#e6e3dd', dark: '#3b3d43', pattern: 'mask' } }) },
  'lobo-negro': { group: 'Lobo', name: 'Negro', ...make(canine, { skull: [0.72, 0.68, 0.74], muzzle: { end: 0.18, length: 0.74, drop: 0.1 }, eye: { r: 0.1, slant: 1.1 }, ear: { length: 0.8, width: 0.23, out: 0.08 }, coat: { base: '#2f3036', light: '#4b4c54', dark: '#17181b', iris: '#e2b13c' } }) },
  'lobo-branco': { group: 'Lobo', name: 'Branco', ...make(canine, { skull: [0.8, 0.74, 0.74], muzzle: { end: 0.2, length: 0.56, start: 0.4 }, ear: { length: 0.6, width: 0.26, x: 0.46 }, tufts: 3, tuftSize: 0.42, coat: { base: '#ece8e1', light: '#ffffff', dark: '#b9b2a8', amount: 1.3 } }) },
  'gato-laranja': { group: 'Gato', name: 'Laranja', ...make(feline, { coat: { base: '#dc8d45', light: '#f8e9d5', dark: '#a9551f', pattern: 'stripes' } }) },
  'gato-siames': { group: 'Gato', name: 'Siamês', ...make(feline, { skull: [0.68, 0.66, 0.68], muzzle: { length: 0.3, end: 0.15, start: 0.28 }, eye: { slant: 0.9, r: 0.135 }, ear: { length: 0.68, width: 0.31, out: 0.26, y: 0.44 }, tufts: 0, coat: { base: '#eadfce', light: '#eadfce', dark: '#4d3a31', iris: '#5aa5da', pattern: 'points', amount: 0.6 } }) },
  'gato-persa': { group: 'Gato', name: 'Persa', ...make(feline, { skull: [0.84, 0.74, 0.7], muzzle: { length: 0.08, end: 0.2, start: 0.34, y: -0.16 }, cheek: { r: 0.42, x: 0.48 }, eye: { r: 0.165, slant: 0.2, x: 0.33 }, ear: { length: 0.36, width: 0.22, x: 0.5 }, tufts: 3, tuftSize: 0.32, coat: { base: '#a7abb3', light: '#d4d6da', dark: '#84878f', amount: 1.25 } }) },
  'felino-leao': { group: 'Felino', name: 'Leão', ...make(feline, { skull: [0.76, 0.74, 0.76], muzzle: { length: 0.42, end: 0.25, start: 0.39, nose: 0.42 }, eye: { r: 0.105, y: 0.12 }, ear: { kind: 'round', length: 0.36, width: 0.2, thick: 0.09, x: 0.5 }, tufts: 0, mane: true, coat: { base: '#cf9a55', light: '#f2dfc0', dark: '#6b3b1d' } }) },
  'felino-tigre': { group: 'Felino', name: 'Tigre', ...make(feline, { skull: [0.82, 0.74, 0.76], muzzle: { length: 0.36, end: 0.25, start: 0.4, nose: 0.4 }, eye: { r: 0.105, y: 0.12 }, ear: { kind: 'round', length: 0.36, width: 0.21, thick: 0.09, x: 0.5 }, tufts: 3, tuftSize: 0.26, coat: { base: '#dd7f2c', light: '#faf1e4', dark: '#231c19', pattern: 'stripes' } }) },
  'felino-lince': { group: 'Felino', name: 'Lince', ...make(feline, { muzzle: { length: 0.26, end: 0.2 }, eye: { r: 0.125 }, ear: { length: 0.64, width: 0.24, tuft: 0.3 }, tufts: 3, tuftSize: 0.46, coat: { base: '#b9966c', light: '#f3eadc', dark: '#3a2c24', pattern: 'spots', amount: 1.2 } }) },
  'cachorro-husky': { group: 'Cachorro', name: 'Husky', ...make(canine, { muzzle: { length: 0.52, end: 0.185, start: 0.36 }, ear: { length: 0.56, width: 0.23, x: 0.4, out: 0.08 }, tufts: 2, coat: { base: '#4a5059', light: '#f6f6f4', dark: '#2a2d33', pattern: 'mask', iris: '#6db3df' } }) },
  'cachorro-labrador': { group: 'Cachorro', name: 'Labrador', ...make(canine, { skull: [0.74, 0.7, 0.72], muzzle: { length: 0.5, end: 0.23, start: 0.36, wide: 1.1, nose: 0.44 }, eye: { slant: 0.2, r: 0.11 }, tufts: 0, ear: { kind: 'floppy', down: true, x: 0.6, y: 0.46, length: 0.82, width: 0.27, out: 0.26, turn: 2.6, back: 0.12 }, coat: { base: '#d9b277', light: '#ecd5ab', dark: '#b98a4c', iris: '#5d3a20', amount: 0.65 } }) },
  'cachorro-pug': { group: 'Cachorro', name: 'Pug', ...make(canine, { skull: [0.8, 0.72, 0.68], muzzle: { length: 0.1, end: 0.26, start: 0.38, wide: 1.3, y: -0.2, nose: 0.36 }, eye: { r: 0.155, x: 0.36, y: 0.08, slant: 0 }, tufts: 0, ear: { kind: 'floppy', down: true, x: 0.6, y: 0.5, length: 0.44, width: 0.2, out: 0.22, turn: 1.8, back: 0.1 }, coat: { base: '#d8b98d', light: '#d8b98d', dark: '#2b2422', iris: '#4b2f1d', pattern: 'points', amount: 0.45 } }) },
  'urso-pardo': { group: 'Urso', name: 'Pardo', ...make(bear, { coat: { base: '#744a2c', light: '#a87d52', dark: '#4b2e1b', iris: '#4b2f1d' } }) },
  'urso-polar': { group: 'Urso', name: 'Polar', ...make(bear, { skull: [0.74, 0.7, 0.76], muzzle: { length: 0.5, end: 0.22, start: 0.36 }, ear: { length: 0.3, width: 0.17 }, coat: { base: '#f1ede2', light: '#ffffff', dark: '#ddd4c0', iris: '#4b2f1d' } }) },
  'urso-panda': { group: 'Urso', name: 'Panda', ...make(bear, { skull: [0.88, 0.78, 0.74], muzzle: { length: 0.2 }, cheek: { r: 0.44, x: 0.48 }, eye: { r: 0.11, x: 0.33, y: 0.06 }, coat: { base: '#f4f2ed', light: '#ffffff', dark: '#1f1f22', pattern: 'patches', iris: '#4b2f1d' } }) },
  'coelho-branco': { group: 'Coelho', name: 'Branco', ...make(rabbit, { coat: { base: '#f3f0ec', light: '#ffffff', dark: '#e3d6d2', iris: '#c2566a' } }) },
  'coelho-lop': { group: 'Coelho', name: 'Orelha caída', ...make(rabbit, { skull: [0.7, 0.7, 0.68], cheek: { r: 0.39 }, ear: { kind: 'floppy', down: true, x: 0.54, y: 0.5, length: 1.25, width: 0.27, out: 0.34, turn: 2.6, back: 0.12 }, coat: { base: '#b98d63', light: '#f0e2cf', dark: '#946843', pattern: 'blaze', amount: 1.2 } }) },
  'coelho-lebre': { group: 'Coelho', name: 'Lebre', ...make(rabbit, { skull: [0.58, 0.62, 0.7], muzzle: { length: 0.36, end: 0.17, start: 0.3 }, cheek: { r: 0.3 }, eye: { x: 0.34, r: 0.13 }, ear: { length: 1.55, width: 0.17, out: 0.36, x: 0.22 }, coat: { base: '#8d7456', light: '#e5d6bd', dark: '#2f261f', amount: 0.8 } }) },
  'dragao-chifrudo': { group: 'Dragão', name: 'Chifrudo', ...make(dragon, { horns: [{ from: 0.13, to: 0.015, points: [[0.32, 0.5, -0.2], [0.44, 0.8, -0.42], [0.52, 1.05, -0.78], [0.5, 1.2, -1.2]] }], spikes: [[[0.58, -0.1, -0.1], [0.95, -0.22, -0.42], 0.12], [[0.48, -0.32, -0.02], [0.78, -0.56, -0.28], 0.1], [[0, 0.62, 0.1], [0, 0.9, -0.08], 0.09], [[0, 0.64, -0.2], [0, 0.98, -0.45], 0.1]], coat: { base: '#6d2f33', light: '#c9a06a', dark: '#3a1a1f', iris: '#e8b62f', horn: '#40302a', amount: 0 } }) },
  'dragao-oriental': { group: 'Dragão', name: 'Oriental', ...make(dragon, { muzzle: { length: 0.82, end: 0.24 }, tufts: 3, tuftSize: 0.42, horns: [{ from: 0.085, to: 0.03, points: [[0.26, 0.5, -0.12], [0.36, 0.85, -0.32], [0.5, 1.15, -0.5], [0.5, 1.42, -0.72]] }, { from: 0.055, to: 0.02, points: [[0.38, 0.9, -0.36], [0.62, 1.05, -0.28], [0.72, 1.25, -0.3]] }, { from: 0.04, to: 0.016, points: [[0.2, -0.16, 1.05], [0.48, -0.1, 1.2], [0.78, -0.26, 1.08], [0.98, -0.12, 0.88]] }], coat: { base: '#2f7d6b', light: '#e9d9a4', dark: '#c0392f', crest: true } }) },
  'dragao-felpudo': { group: 'Dragão', name: 'Felpudo', ...make(dragon, { skull: [0.74, 0.68, 0.72], muzzle: { length: 0.42, end: 0.21, start: 0.36 }, eye: { r: 0.14, slant: 0.4 }, tufts: 2, ear: { kind: 'pointed', x: 0.52, y: 0.34, length: 0.5, width: 0.23, out: 0.6, back: -0.15 }, horns: [{ from: 0.1, to: 0.03, points: [[0.26, 0.58, -0.08], [0.32, 0.85, -0.2], [0.3, 1.08, -0.42]] }], coat: { base: '#7e8fc9', light: '#eef0fb', dark: '#4a5796', iris: '#7d5fc0', amount: 1.3 } }) },
}

/** Constrói a cabeça, já pintada. head diz onde ficam os olhos, pra depois furar a máscara. */
export function buildHead(id, withFur, vertices = 170000) {
  const d = HEADS[id]
  const head = assemble(d)
  const e = d.ear
  const reach = { x: 1.6, y0: -1.35, y1: 2.35, z0: -1.4, z1: head.muzzleTip + 0.3 }
  if (e.down) reach.y1 = 1.4
  // Primeiro bem grosseiro, só pra saber a área; depois na medida certa.
  const rough = extract(sample(head.field, reach, 0.05)).positions.length / 3
  const h = 0.05 * Math.sqrt(rough / vertices)
  const { positions, index } = extract(sample(head.field, reach, h))
  polish(positions, index, 2)
  const mesh = { positions, index, mask: new Float32Array(positions.length / 3) }
  mesh.fur = paint(d, head, positions, withFur)
  mesh.head = { eyes: head.eye, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], worn: false }
  return mesh
}
