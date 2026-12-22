// Laço: corta tudo o que está dentro de um contorno desenhado na tela, de frente até o fundo.
import { keepMain } from './hollow.js'
import { extract, follower, FUR, polish, relaxer, signedField } from './remesh.js'

const SHELL = 0.5 // mesma folga do remesh, pra não perder pontas finas
const CELLS = 220

/** Distância até o contorno, em pixels: positiva dentro, negativa fora. Fica pronta numa tabela. */
export function outline(points) {
  const n = points.length
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1])
  const pad = 24
  const x0 = Math.min(...xs) - pad, y0 = Math.min(...ys) - pad
  const step = Math.max(Math.max(...xs) + pad - x0, Math.max(...ys) + pad - y0) / (CELLS - 1)
  const exact = (x, y) => {
    let best = Infinity, inside = false
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const [ax, ay] = points[j], [bx, by] = points[i]
      const dx = bx - ax, dy = by - ay
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)))
      best = Math.min(best, (ax + dx * t - x) ** 2 + (ay + dy * t - y) ** 2)
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside
    }
    return inside ? Math.sqrt(best) : -Math.sqrt(best)
  }
  const table = new Float32Array(CELLS * CELLS)
  for (let j = 0; j < CELLS; j++) for (let i = 0; i < CELLS; i++) table[j * CELLS + i] = exact(x0 + i * step, y0 + j * step)
  return (x, y) => {
    const u = (x - x0) / step, v = (y - y0) / step
    if (!(u >= 0 && v >= 0 && u < CELLS - 1 && v < CELLS - 1)) return -pad
    const i = u | 0, j = v | 0, a = u - i, b = v - j, o = j * CELLS + i
    return (table[o] * (1 - a) + table[o + 1] * a) * (1 - b) + (table[o + CELLS] * (1 - a) + table[o + CELLS + 1] * a) * b
  }
}

/**
 * view: { matrix (projeção × câmera), width, height, pixel (tamanho de 1 px à distância 1), flat }.
 * Devolve a malha cortada, null se não sobrou nada, ou undefined se o laço não pegou esta peça.
 */
export function trim(mesh, points, view, symmetry) {
  const inside = outline(points)
  const m = view.matrix
  const side = (x, y, z) => {
    const w = m[3] * x + m[7] * y + m[11] * z + m[15]
    if (w <= 0) return -1 // atrás da câmera
    const sx = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w + 1) * 0.5 * view.width
    const sy = (1 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * 0.5 * view.height
    return inside(sx, sy) * w * view.pixel
  }
  /** Positivo dentro do corte, em unidades do modelo. */
  const cut = symmetry ? (x, y, z) => Math.max(side(x, y, z), side(-x, y, z)) : side

  const p = mesh.positions
  let hit = 0
  for (let i = 0; i < p.length; i += 3) if (cut(p[i], p[i + 1], p[i + 2]) > 0) hit++
  if (!hit) return undefined
  if (hit === p.length / 3) return null

  const grid = signedField(mesh, p.length / 3)
  const { field, nx, ny, nz, ox, oy, oz, h } = grid
  for (let k = 0, o = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, o++) {
        const f = field[o] - SHELL * h
        // Longe da massinha o corte não muda nada.
        field[o] = (f > 2 * h ? f : Math.max(f, cut(ox + i * h, oy + j * h, oz + k * h))) || 1e-7
      }
  const raw = extract(grid)
  if (!raw.index.length) return null
  const { positions, index } = keepMain(raw, 0.0005)
  const count = positions.length / 3
  const out = { positions, index, mask: new Float32Array(count) }
  if (mesh.fur) out.fur = new Float32Array(count * FUR)
  if (mesh.head) out.head = mesh.head

  // O que não foi cortado encosta de novo no original; a face do corte fica como está.
  const original = follower(mesh)
  const relax = relaxer(positions, index)
  for (let pass = 0; pass < 2; pass++) {
    relax(0.5)
    for (let v = 0; v < count; v++) {
      const o = v * 3
      if (cut(positions[o], positions[o + 1], positions[o + 2]) > -0.6 * h) continue
      original.snap(positions, v).point.toArray(positions, o)
    }
  }
  polish(positions, index, 6)
  for (let v = 0; v < count; v++) {
    const near = original.snap(positions, v).distance < h
    if (near) original.copy(out, v)
  }
  return out
}
