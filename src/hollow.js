// Transforma um modelo cheio numa máscara de vestir: casca oca, aberta atrás e com furos nos olhos.
import { Matrix4, Vector3 } from 'three'
import { extract, follower, FUR, polish, signedField } from './remesh.js'

const VERTICES = 260000
export const MM = 115 // uma unidade do modelo, numa máscara do tamanho de um rosto adulto
export const THICKNESS = 3.2 / MM

/** Completa a distância pra dentro do modelo, até a profundidade pedida. */
function deepen({ field, nx, ny, nz, h }, depth) {
  const slab = nx * ny
  const known = new Uint8Array(field.length)
  const deep = -(depth + 3 * h)
  for (let i = 0; i < field.length; i++) {
    if (field[i] >= -1.2 * h) known[i] = 1
    else field[i] = deep
  }
  // Varre a grade nos oito sentidos, levando a distância de vizinho em vizinho.
  for (let s = 0; s < 8; s++) {
    const [fx, fy, fz] = [s & 1, s & 2, s & 4]
    for (let c = 1; c < nz - 1; c++) {
      const k = fz ? nz - 1 - c : c
      for (let b = 1; b < ny - 1; b++) {
        const j = fy ? ny - 1 - b : b
        for (let a = 1; a < nx - 1; a++) {
          const o = k * slab + j * nx + (fx ? nx - 1 - a : a)
          if (known[o]) continue
          let p = -Math.max(field[o - 1], field[o + 1]), q = -Math.max(field[o - nx], field[o + nx]), r = -Math.max(field[o - slab], field[o + slab])
          if (p > q) [p, q] = [q, p]
          if (q > r) [q, r] = [r, q]
          if (p > q) [p, q] = [q, p]
          let d = p + h
          if (d > q) {
            d = (p + q + Math.sqrt(Math.max(0, 2 * h * h - (p - q) ** 2))) / 2
            if (d > r) {
              const sum = p + q + r
              d = (sum + Math.sqrt(Math.max(0, sum * sum - 3 * (p * p + q * q + r * r - h * h)))) / 3
            }
          }
          if (-d > field[o]) field[o] = -d
        }
      }
    }
  }
}

/** Fica só com as partes grandes: joga fora lascas e bolhas fechadas. */
export function keepMain({ positions, index }, share = 0.03) {
  const count = positions.length / 3
  const parent = new Uint32Array(count).map((_, i) => i)
  const find = (i) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]]
    return i
  }
  for (let i = 0; i < index.length; i += 3) {
    parent[find(index[i])] = find(index[i + 1])
    parent[find(index[i + 1])] = find(index[i + 2])
  }
  const p = positions
  const volume = new Map()
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i] * 3, b = index[i + 1] * 3, c = index[i + 2] * 3
    const v = p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) + p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])
    const root = find(index[i])
    volume.set(root, (volume.get(root) ?? 0) + v)
  }
  const limit = Math.max(...volume.values()) * share
  const moved = new Int32Array(count).fill(-1)
  const points = [], faces = []
  for (let i = 0; i < index.length; i++) {
    const v = index[i]
    if (volume.get(find(v)) < limit) continue
    if (moved[v] < 0) {
      moved[v] = points.length / 3
      points.push(p[v * 3], p[v * 3 + 1], p[v * 3 + 2])
    }
    faces.push(moved[v])
  }
  return { positions: new Float32Array(points), index: new Uint32Array(faces) }
}

/**
 * A abertura de trás é inclinada: funda embaixo, pra entrar o rosto, e mais pra trás em cima,
 * pra não fatiar orelhas e chifres.
 */
const BACK = -0.15, TILT = 1.3
export const openingAt = (y) => BACK - Math.max(0, y - 0.2) * TILT

/** Recebe uma cabeça pronta (com head) mesmo que já tenha sido esculpida, movida ou girada. */
export function wearable(mesh, vertices) {
  const matrix = new Matrix4().fromArray(mesh.head.matrix)
  const place = (positions, m) => {
    const out = new Float32Array(positions.length), point = new Vector3()
    for (let i = 0; i < out.length; i += 3) point.fromArray(positions, i).applyMatrix4(m).toArray(out, i)
    return out
  }
  const local = { ...mesh, positions: place(mesh.positions, matrix.clone().invert()) }
  const out = hollow(local, { thickness: THICKNESS, eyes: mesh.head.eyes }, vertices)
  out.positions = place(out.positions, matrix)
  out.head = { ...mesh.head, worn: true }
  return out
}

/** thickness em unidades do modelo; eyes: [distância do meio, altura, raio]. */
export function hollow(mesh, { thickness, eyes }, vertices = VERTICES) {
  const grid = signedField(mesh, vertices, thickness / 3)
  const { field, nx, ny, nz, ox, oy, oz, h } = grid
  deepen(grid, thickness)
  const [ex, ey, er] = eyes
  const slope = Math.hypot(1, TILT)
  for (let k = 0, o = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      const y = oy + j * h
      const cut = (openingAt(y) - (oz + k * h)) / (y > 0.2 ? slope : 1)
      const dy = (oy + j * h - ey) / 0.85 // furo um pouco mais largo que alto
      for (let i = 0; i < nx; i++, o++) {
        const f = field[o]
        const hole = er - Math.hypot(Math.abs(ox + i * h) - ex, dy)
        field[o] = Math.max(f, -(f + thickness), cut, hole) || 1e-7
      }
    }
  }
  const { positions, index } = keepMain(extract(grid))
  polish(positions, index, 4)
  const count = positions.length / 3
  const out = { positions, index, mask: new Float32Array(count) }
  if (mesh.fur) out.fur = new Float32Array(count * FUR)
  const original = follower(mesh)
  for (let v = 0; v < count; v++) {
    const outside = (original.snap(positions, v, thickness * 2) ?? original.snap(positions, v)).distance < thickness * 0.4
    original.copy(out, v)
    if (!outside) {
      out.mask[v] = 0
      if (out.fur) out.fur[v * FUR] = out.fur[v * FUR + 7] = 0 // por dentro não tem pelo nem tinta
    }
  }
  return out
}
