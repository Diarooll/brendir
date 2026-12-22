// Refaz a malha com triângulos do mesmo tamanho, sempre fechada.
// 1) mede a distância até o modelo numa grade; 2) separa dentro e fora;
// 3) cria a nova superfície; 4) encosta os pontos no modelo original e tira o serrilhado.
import { BufferAttribute, BufferGeometry, Vector3 } from 'three'
import { MeshBVH } from 'three-mesh-bvh'

const MAX_GRID_POINTS = 60e6
// A superfície é capturada um pouco pra fora (em quadradinhos da grade) e depois encostada
// no original. Assim pontas mais finas que a grade não somem nem ficam serrilhadas.
const SHELL = 0.5
const REACH = 1 + SHELL

// Cubo: o canto c tem x = bit 0, y = bit 1, z = bit 2. Aresta = canto menor + eixo.
const EDGES = []
const EDGE_ID = Array.from({ length: 8 }, () => [-1, -1, -1])
for (let axis = 0; axis < 3; axis++)
  for (let c = 0; c < 8; c++)
    if (!(c & (1 << axis))) {
      EDGE_ID[c][axis] = EDGES.length
      EDGES.push([c, c | (1 << axis), axis])
    }

/** Para cada combinação de cantos, diz a qual pedaço de superfície cada aresta pertence. */
const PATCHES = Array.from({ length: 256 }, (_, config) => {
  const inside = (c) => (config >> c) & 1
  const parent = EDGES.map((_, i) => i)
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  const edgeBetween = (a, b) => EDGE_ID[Math.min(a, b)][Math.log2(a ^ b)]
  for (let axis = 0; axis < 3; axis++) {
    const u = 1 << ((axis + 1) % 3), v = 1 << ((axis + 2) % 3)
    for (const base of [0, 1 << axis]) {
      const q = [base, base | u, base | u | v, base | v]
      const e = q.map((c, i) => edgeBetween(c, q[(i + 1) % 4]))
      const crossed = e.filter((_, i) => inside(q[i]) !== inside(q[(i + 1) % 4]))
      if (crossed.length === 2) parent[find(crossed[0])] = find(crossed[1])
      if (crossed.length === 4)
        q.forEach((c, i) => { if (inside(c)) parent[find(e[(i + 3) % 4])] = find(e[i]) })
    }
  }
  const ids = new Map()
  const patch = EDGES.map(([a, b], i) => {
    if (inside(a) === inside(b)) return -1
    const root = find(i)
    if (!ids.has(root)) ids.set(root, ids.size)
    return ids.get(root)
  })
  return { patch, count: ids.size }
})

/** Quadrado da distância do ponto ao triângulo (Ericson, Real-Time Collision Detection). */
function distance2(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) {
  const abx = bx - ax, aby = by - ay, abz = bz - az
  const acx = cx - ax, acy = cy - ay, acz = cz - az
  const apx = px - ax, apy = py - ay, apz = pz - az
  const d1 = abx * apx + aby * apy + abz * apz
  const d2 = acx * apx + acy * apy + acz * apz
  let v = 0, w = 0
  if (!(d1 <= 0 && d2 <= 0)) {
    const bpx = px - bx, bpy = py - by, bpz = pz - bz
    const d3 = abx * bpx + aby * bpy + abz * bpz
    const d4 = acx * bpx + acy * bpy + acz * bpz
    const cpx = px - cx, cpy = py - cy, cpz = pz - cz
    const d5 = abx * cpx + aby * cpy + abz * cpz
    const d6 = acx * cpx + acy * cpy + acz * cpz
    const vc = d1 * d4 - d3 * d2
    const vb = d5 * d2 - d1 * d6
    const va = d3 * d6 - d5 * d4
    if (d3 >= 0 && d4 <= d3) v = 1
    else if (vc <= 0 && d1 >= 0 && d3 <= 0) v = d1 / (d1 - d3)
    else if (d6 >= 0 && d5 <= d6) w = 1
    else if (vb <= 0 && d2 >= 0 && d6 <= 0) w = d2 / (d2 - d6)
    else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
      w = (d4 - d3) / (d4 - d3 + (d5 - d6))
      v = 1 - w
    } else {
      const sum = va + vb + vc
      if (sum > 0) {
        v = vb / sum
        w = vc / sum
      }
    }
  }
  const x = apx - abx * v - acx * w
  const y = apy - aby * v - acy * w
  const z = apz - abz * v - acz * w
  return x * x + y * y + z * z
}

/** Distância até o modelo numa grade: negativa dentro, positiva fora, certa só perto da superfície. */
export function signedField({ positions: p, index }, targetVertices, largestCell = Infinity) {
  // ---------- tamanho da grade ----------
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < p.length; i++) {
    const k = i % 3
    if (p[i] < min[k]) min[k] = p[i]
    if (p[i] > max[k]) max[k] = p[i]
  }
  let area = 0
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2
  }
  const reachX = Math.max(-min[0], max[0])
  const box = Math.max(1e-9, 2 * reachX * (max[1] - min[1]) * (max[2] - min[2]))
  const wanted = Math.min(largestCell, Math.sqrt((1.5 * area) / targetVertices))
  const h = Math.max(wanted, Math.cbrt(box / MAX_GRID_POINTS))

  // Em x a grade é espelhada no zero, pra malha nova continuar simétrica.
  const half = Math.ceil(reachX / h) + 3
  const nx = half * 2
  const ny = Math.ceil((max[1] - min[1]) / h) + 8
  const nz = Math.ceil((max[2] - min[2]) / h) + 8
  const ox = (0.5 - half) * h
  const oy = min[1] - 3.5137 * h
  const oz = min[2] - 3.4871 * h
  const row = nx, slab = nx * ny
  const field = new Float32Array(slab * nz).fill(4 * h * h)

  // ---------- distância e cruzamentos ----------
  const columnHead = new Int32Array(ny * nz).fill(-1)
  const crossX = [], crossTurn = [], crossNext = []
  // Mesma conta para os dois triângulos que dividem a aresta: nunca sobra fresta.
  const side = (i, j, y, z) => {
    const flip = i > j
    const a = (flip ? j : i) * 3, b = (flip ? i : j) * 3
    const value = (p[b + 1] - p[a + 1]) * (z - p[a + 2]) - (p[b + 2] - p[a + 2]) * (y - p[a + 1])
    return flip ? -value : value
  }
  const positive = (value, i, j) => (value === 0 ? i < j : value > 0)

  for (let t = 0; t < index.length; t += 3) {
    const ia = index[t], ib = index[t + 1], ic = index[t + 2]
    const ax = p[ia * 3], ay = p[ia * 3 + 1], az = p[ia * 3 + 2]
    const bx = p[ib * 3], by = p[ib * 3 + 1], bz = p[ib * 3 + 2]
    const cx = p[ic * 3], cy = p[ic * 3 + 1], cz = p[ic * 3 + 2]
    // Num triângulo comprido e torto, quase toda a caixa em volta está longe dele: pula pela distância ao plano.
    let ux = (by - ay) * (cz - az) - (bz - az) * (cy - ay), uy = (bz - az) * (cx - ax) - (bx - ax) * (cz - az), uz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    const ul = Math.hypot(ux, uy, uz) || 1
    ux /= ul
    uy /= ul
    uz /= ul
    const x0 = Math.ceil((Math.min(ax, bx, cx) - ox) / h - REACH), x1 = Math.floor((Math.max(ax, bx, cx) - ox) / h + REACH)
    const y0 = Math.ceil((Math.min(ay, by, cy) - oy) / h - REACH), y1 = Math.floor((Math.max(ay, by, cy) - oy) / h + REACH)
    const z0 = Math.ceil((Math.min(az, bz, cz) - oz) / h - REACH), z1 = Math.floor((Math.max(az, bz, cz) - oz) / h + REACH)
    for (let k = z0; k <= z1; k++) {
      const z = oz + k * h
      for (let j = y0; j <= y1; j++) {
        const y = oy + j * h
        const o = k * slab + j * row
        const away = (ox - ax) * ux + (y - ay) * uy + (z - az) * uz
        for (let i = x0; i <= x1; i++) {
          if (Math.abs(away + i * h * ux) > REACH * h) continue
          const d = distance2(ox + i * h, y, z, ax, ay, az, bx, by, bz, cx, cy, cz)
          if (d < field[o + i]) field[o + i] = d
        }
        const eab = side(ia, ib, y, z), ebc = side(ib, ic, y, z), eca = side(ic, ia, y, z)
        const s = positive(eab, ia, ib)
        if (s !== positive(ebc, ib, ic) || s !== positive(eca, ic, ia)) continue
        const total = eab + ebc + eca
        if (total === 0) continue
        const column = k * ny + j
        crossX.push((ax * ebc + bx * eca + cx * eab) / total)
        crossTurn.push(s ? -1 : 1)
        crossNext.push(columnHead[column])
        columnHead[column] = crossX.length - 1
      }
    }
  }

  // ---------- dentro (negativo) ou fora (positivo) ----------
  for (let i = 0; i < field.length; i++) field[i] = Math.sqrt(field[i])
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++) {
      const list = []
      for (let c = columnHead[k * ny + j]; c !== -1; c = crossNext[c]) list.push(c)
      if (!list.length) continue
      list.sort((a, b) => crossX[a] - crossX[b])
      const o = k * slab + j * row
      let winding = 0, next = 0
      for (let i = 0; i < nx; i++) {
        const x = ox + i * h
        while (next < list.length && crossX[list[next]] < x) winding += crossTurn[list[next++]]
        if (winding > 0) field[o + i] = -Math.max(field[o + i], 1e-7)
      }
    }
  return { field, nx, ny, nz, ox, oy, oz, h }
}

/** Superfície fechada onde o campo passa de negativo pra positivo. */
export function extract({ field, nx, ny, nz, ox, oy, oz, h }) {
  const row = nx, slab = nx * ny
  // ---------- nova superfície ----------
  const STEP = [1, row, slab]
  const cornerStep = Array.from({ length: 8 }, (_, c) => (c & 1) + ((c >> 1) & 1) * row + ((c >> 2) & 1) * slab)
  const cellVertex = new Int32Array(field.length)
  const cellConfig = new Uint8Array(field.length)
  const out = []
  const active = [] // cubinhos por onde a superfície passa
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++) {
      let o = k * slab + j * row
      // Anda em x aproveitando os quatro cantos do cubinho anterior.
      let ahead = (field[o] < 0 ? 1 : 0) | (field[o + row] < 0 ? 4 : 0) | (field[o + slab] < 0 ? 16 : 0) | (field[o + slab + row] < 0 ? 64 : 0)
      for (let i = 0; i < nx - 1; i++, o++) {
        const n = o + 1
        const next = (field[n] < 0 ? 1 : 0) | (field[n + row] < 0 ? 4 : 0) | (field[n + slab] < 0 ? 16 : 0) | (field[n + slab + row] < 0 ? 64 : 0)
        const config = ahead | (next << 1)
        ahead = next
        if (config === 0 || config === 255) continue
        active.push(o)
        cellConfig[o] = config
        cellVertex[o] = out.length / 3
        const { patch, count } = PATCHES[config]
        for (let q = 0; q < count; q++) {
          let x = 0, y = 0, z = 0, n = 0
          for (let e = 0; e < 12; e++) {
            if (patch[e] !== q) continue
            const [c0, c1, axis] = EDGES[e]
            const f0 = field[o + cornerStep[c0]], f1 = field[o + cornerStep[c1]]
            const t = f0 / (f0 - f1)
            x += (c0 & 1) + (axis === 0 ? t : 0)
            y += ((c0 >> 1) & 1) + (axis === 1 ? t : 0)
            z += ((c0 >> 2) & 1) + (axis === 2 ? t : 0)
            n++
          }
          out.push(ox + (i + x / n) * h, oy + (j + y / n) * h, oz + (k + z / n) * h)
        }
      }
    }

  const positions = new Float32Array(out)
  const faces = []
  const gap = (a, b) =>
    (positions[a * 3] - positions[b * 3]) ** 2 +
    (positions[a * 3 + 1] - positions[b * 3 + 1]) ** 2 +
    (positions[a * 3 + 2] - positions[b * 3 + 2]) ** 2
  // Só quem está num cubinho ativo pode ter vizinho do outro lado.
  for (const o of active) {
    const inside = field[o] < 0
    for (let axis = 0; axis < 3; axis++) {
      if (inside === field[o + STEP[axis]] < 0) continue
      const u = (axis + 1) % 3, v = (axis + 2) % 3
      const at = (du, dv) => {
        const cell = o - du * STEP[u] - dv * STEP[v]
        const edge = EDGE_ID[(du << u) | (dv << v)][axis]
        return cellVertex[cell] + PATCHES[cellConfig[cell]].patch[edge]
      }
      let a = at(1, 1), b = at(0, 1), c = at(0, 0), d = at(1, 0)
      if (!inside) [b, d] = [d, b]
      if (gap(a, c) <= gap(b, d)) faces.push(a, b, c, a, c, d)
      else faces.push(a, b, d, b, c, d)
    }
  }
  return { positions, index: new Uint32Array(faces) }
}


/** Aproxima cada ponto da média dos vizinhos (amount negativo afasta). only: marca quais mexer. */
export function relaxer(positions, index) {
  const sum = new Float32Array(positions.length)
  const links = new Uint16Array(positions.length / 3)
  return (amount, only) => {
    sum.fill(0)
    links.fill(0)
    for (let t = 0; t < index.length; t += 3)
      for (let e = 0; e < 3; e++) {
        const a = index[t + e] * 3, b = index[t + ((e + 1) % 3)] * 3
        sum[a] += positions[b]
        sum[a + 1] += positions[b + 1]
        sum[a + 2] += positions[b + 2]
        links[a / 3]++
      }
    for (let i = 0; i < sum.length; i++) {
      const v = (i / 3) | 0
      if (!only || only[v]) positions[i] += (sum[i] / links[v] - positions[i]) * amount
    }
  }
}

/** Alisa o serrilhado sem encolher (Taubin). */
export function polish(positions, index, times) {
  const relax = relaxer(positions, index)
  for (let i = 0; i < times; i++) {
    relax(0.5)
    relax(-0.53)
  }
}

export const FUR = 8 // por ponto: quantidade de pelo, direção (x, y, z), cor (r, g, b) e quanto a cor cobre

/** Procura o ponto mais perto no modelo original e copia de lá a máscara e o pelo. */
export function follower({ positions, index, mask, fur }) {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(positions, 3))
  geometry.setIndex(new BufferAttribute(index.slice(), 1))
  const bvh = new MeshBVH(geometry)
  const source = geometry.index.array
  const point = new Vector3()
  const hit = { point: new Vector3(), distance: 0, faceIndex: 0 }
  return {
    /** reach: até onde procurar. Devolve null se não há nada tão perto. */
    snap(target, v, reach = Infinity) {
      return bvh.closestPointToPoint(point.fromArray(target, v * 3), hit, 0, reach)
    },
    /** Copia pro ponto v o que está na última face achada. */
    copy(out, v) {
      const f = hit.faceIndex * 3
      if (mask) out.mask[v] = (mask[source[f]] + mask[source[f + 1]] + mask[source[f + 2]]) / 3
      if (fur)
        for (let k = 0; k < FUR; k++)
          out.fur[v * FUR + k] = (fur[source[f] * FUR + k] + fur[source[f + 1] * FUR + k] + fur[source[f + 2] * FUR + k]) / 3
    },
  }
}

/** targetVertices: quantos pontos a malha nova deve ter, mais ou menos. */
export function remesh(mesh, targetVertices) {
  const grid = signedField(mesh, targetVertices)
  const { field, h } = grid
  for (let i = 0; i < field.length; i++) field[i] = field[i] - SHELL * h || 1e-7
  const { positions, index } = extract(grid)
  const count = positions.length / 3
  const out = { positions, index, mask: new Float32Array(count) }
  if (mesh.fur) out.fur = new Float32Array(count * FUR)

  // Encosta no original.
  const original = follower(mesh)
  const relax = relaxer(positions, index)
  for (let pass = 0; pass < 2; pass++) {
    relax(0.5)
    for (let v = 0; v < count; v++) {
      original.snap(positions, v).point.toArray(positions, v * 3)
      if (pass === 1) original.copy(out, v)
    }
  }
  polish(positions, index, 6)
  return out
}
