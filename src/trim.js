// Laço: corta tudo o que está dentro de um contorno desenhado na tela, de frente até o fundo.
import { keepMain } from './hollow.js'
import { extract, follower, FUR, polish, relaxer, signedField } from './remesh.js'

const SHELL = 0.5 // mesma folga do remesh, pra não perder pontas finas
const ROUND = 1.5 // raio da borda do corte, em quadradinhos da grade: mais fina que isso, sairia serrilhada
const CELLS = 220

/** Tira o tremido da mão: refaz o contorno com pontos iguais e suaviza cada um com os vizinhos. */
export function steady(points) {
  const n = points.length
  const lengths = points.map(([x, y], i) => Math.hypot(points[(i + 1) % n][0] - x, points[(i + 1) % n][1] - y))
  const total = lengths.reduce((a, b) => a + b, 0)
  const count = Math.max(12, Math.min(300, Math.round(total / 4)))
  let line = []
  for (let i = 0, k = 0, before = 0; i < count; i++) {
    const goal = (i / count) * total
    while (k < n - 1 && before + lengths[k] < goal) before += lengths[k++]
    const t = (goal - before) / (lengths[k] || 1), [ax, ay] = points[k], [bx, by] = points[(k + 1) % n]
    line.push([ax + (bx - ax) * t, ay + (by - ay) * t])
  }
  // Alisa numa distância de uns 12 px, ou menos se o laço for pequeno.
  const reach = Math.min(12, total / 40) / (total / count)
  for (let pass = Math.round(2 * reach * reach); pass > 0; pass--)
    line = line.map((p, i) => {
      const a = line[(i + count - 1) % count], b = line[(i + 1) % count]
      return [(a[0] + 2 * p[0] + b[0]) / 4, (a[1] + 2 * p[1] + b[1]) / 4]
    })
  return line
}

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
  const inside = outline(steady(points))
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
  const round = ROUND * h
  for (let k = 0, o = 0; k < nz; k++)
    for (let j = 0; j < ny; j++) {
      let far = 0, removed = false // quantos quadradinhos ainda estão longe do contorno, e de que lado
      for (let i = 0; i < nx; i++, o++) {
        const f = field[o]
        // Longe da massinha o corte não muda nada.
        if (f > 1.6 * h) {
          far--
          continue
        }
        if (far-- > 0) {
          field[o] = removed ? 2 * h : f - SHELL * h || 1e-7
          continue
        }
        const c = cut(ox + i * h, oy + j * h, oz + k * h)
        // A distância muda no máximo uns 1,5 h por quadradinho.
        far = Math.floor((Math.abs(c) / h - 4) / 1.5)
        removed = c > 0
        // A folga some perto do corte, senão sobraria uma aba na borda.
        const a = f - SHELL * h * Math.min(1, Math.max(0, (-c / h - ROUND) / 2)) + round, b = c + round
        field[o] = (a > 0 && b > 0 ? Math.hypot(a, b) : Math.max(a, b)) - round || 1e-7
      }
    }
  const raw = extract(grid)
  if (!raw.index.length) return null
  const { positions, index } = keepMain(raw, 0.0005)
  const count = positions.length / 3
  const out = { positions, index, mask: new Float32Array(count) }
  if (mesh.fur) out.fur = new Float32Array(count * FUR)
  if (mesh.head) out.head = mesh.head

  // O que não foi cortado encosta de novo no original, e a face do corte vai pro contorno exato.
  // Entre os dois fica a borda arredondada, que só é alisada.
  const original = follower(mesh)
  const relax = relaxer(positions, index)
  const toCut = (o) => {
    const [x, y, z] = [positions[o], positions[o + 1], positions[o + 2]]
    const e = h * 0.25, c = cut(x, y, z)
    const gx = (cut(x + e, y, z) - cut(x - e, y, z)) / (2 * e), gy = (cut(x, y + e, z) - cut(x, y - e, z)) / (2 * e), gz = (cut(x, y, z + e) - cut(x, y, z - e)) / (2 * e)
    const g2 = gx * gx + gy * gy + gz * gz
    if (g2 < 0.1) return
    const k = Math.min(h, Math.max(-h, c)) / g2
    positions[o] = x - gx * k
    positions[o + 1] = y - gy * k
    positions[o + 2] = z - gz * k
  }
  const edge = new Uint8Array(count)
  for (let pass = 0; pass < 2; pass++) {
    relax(0.5)
    for (let v = 0; v < count; v++) {
      const o = v * 3
      const near = original.snap(positions, v, round)
      if (cut(positions[o], positions[o + 1], positions[o + 2]) < -round) near?.point.toArray(positions, o)
      else if (near) edge[v] = 1
      else toCut(o)
    }
  }
  for (let i = 0; i < 6; i++) relax(0.5, edge)
  polish(positions, index, 6)
  if (mesh.fur || mesh.mask?.some((x) => x > 0))
    for (let v = 0; v < count; v++) if (original.snap(positions, v, h)) original.copy(out, v)
  return out
}
