// Formas prontas e operações com a malha inteira.
import { BoxGeometry, CapsuleGeometry, ConeGeometry, CylinderGeometry } from 'three'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { FUR, remesh } from './remesh.js'
import { buildSphere } from './sculpt.js'

export const SHAPES = { ball: 'Bola', capsule: 'Cápsula', cone: 'Cone', cylinder: 'Cilindro', cube: 'Cubo' }
const SHAPE_VERTICES = 40000

export function buildShape(kind) {
  if (kind === 'ball') {
    const ball = buildSphere(6)
    for (let i = 0; i < ball.positions.length; i++) ball.positions[i] *= 0.45
    return { ...ball, mask: new Float32Array(ball.positions.length / 3) }
  }
  const geometry = {
    capsule: () => new CapsuleGeometry(0.25, 0.6, 24, 64),
    cone: () => new ConeGeometry(0.4, 0.9, 96),
    cylinder: () => new CylinderGeometry(0.35, 0.35, 0.8, 96),
    cube: () => new BoxGeometry(0.75, 0.75, 0.75),
  }[kind]()
  geometry.deleteAttribute('normal')
  geometry.deleteAttribute('uv')
  const closed = mergeVertices(geometry, 1e-5)
  // Joga fora os triângulos que viraram um ponto (topo do cone e da cápsula).
  const all = closed.index.array, index = []
  for (let i = 0; i < all.length; i += 3) {
    const [a, b, c] = [all[i], all[i + 1], all[i + 2]]
    if (a !== b && b !== c && c !== a) index.push(a, b, c)
  }
  return remesh({ positions: new Float32Array(closed.attributes.position.array), index: new Uint32Array(index) }, SHAPE_VERTICES)
}

/** Cópia do outro lado do eixo X. Inverte os triângulos pra continuarem virados pra fora. */
export function mirrorMesh({ positions, index, mask, fur }) {
  const out = { positions: positions.slice(), index: index.slice(), mask: mask.slice() }
  for (let i = 0; i < out.positions.length; i += 3) out.positions[i] *= -1
  if (fur) {
    out.fur = fur.slice()
    for (let i = 1; i < fur.length; i += FUR) out.fur[i] *= -1
  }
  for (let i = 0; i < out.index.length; i += 3) {
    const b = out.index[i + 1]
    out.index[i + 1] = out.index[i + 2]
    out.index[i + 2] = b
  }
  return out
}

/** Junta várias malhas numa lista só (ainda sobrepostas; quem funde é o remesh). */
export function joinMeshes(meshes) {
  const total = (key) => meshes.reduce((n, m) => n + m[key].length, 0)
  const positions = new Float32Array(total('positions'))
  const index = new Uint32Array(total('index'))
  const mask = new Float32Array(total('mask'))
  const fur = meshes.some((m) => m.fur) ? new Float32Array(mask.length * FUR) : undefined
  let v = 0, i = 0
  for (const m of meshes) {
    positions.set(m.positions, v * 3)
    mask.set(m.mask, v)
    if (m.fur) fur.set(m.fur, v * FUR)
    for (let k = 0; k < m.index.length; k++) index[i + k] = m.index[k] + v
    v += m.mask.length
    i += m.index.length
  }
  return { positions, index, mask, fur }
}

export const fuse = (meshes, vertices) => remesh(joinMeshes(meshes), vertices)

/** Confere se a malha está fechada e quantas partes soltas ela tem. */
export function inspect({ positions, index }) {
  const count = positions.length / 3
  // Numa malha fechada, cada aresta é usada o mesmo número de vezes em cada sentido.
  const turns = new Map()
  const parent = new Uint32Array(count).map((_, i) => i)
  const find = (i) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]]
    return i
  }
  for (let i = 0; i < index.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const a = index[i + k], b = index[i + ((k + 1) % 3)]
      const key = a < b ? a * count + b : b * count + a
      const turn = (turns.get(key) ?? 0) + (a < b ? 1 : -1)
      if (turn) turns.set(key, turn)
      else turns.delete(key)
      parent[find(a)] = find(b)
    }
  // Bolhas internas têm volume negativo e não contam como parte solta.
  const volumes = new Map()
  const p = positions
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i] * 3, b = index[i + 1] * 3, c = index[i + 2] * 3
    const v =
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) +
      p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])
    const root = find(index[i])
    volumes.set(root, (volumes.get(root) ?? 0) + v / 6)
  }
  return { closed: turns.size === 0, parts: [...volumes.values()].filter((v) => v > 0).length }
}

export function bounds(meshes) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (const { positions } of meshes)
    for (let i = 0; i < positions.length; i++) {
      const k = i % 3
      if (positions[i] < min[k]) min[k] = positions[i]
      if (positions[i] > max[k]) max[k] = positions[i]
    }
  return { min, max }
}

/** STL binário em milímetros, em pé na mesa da impressora (Z pra cima) e centralizado. */
export function toSTL(mesh, heightMm) {
  const { positions, index } = mesh
  const { min, max } = bounds([mesh])
  const scale = heightMm / (max[1] - min[1])
  const cx = (min[0] + max[0]) / 2, cz = (min[2] + max[2]) / 2
  const bytes = new ArrayBuffer(84 + (index.length / 3) * 50)
  const view = new DataView(bytes)
  view.setUint32(80, index.length / 3, true)
  let o = 84
  const t = new Float32Array(9)
  for (let i = 0; i < index.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = index[i + k] * 3
      t[k * 3] = (positions[v] - cx) * scale
      t[k * 3 + 1] = -(positions[v + 2] - cz) * scale
      t[k * 3 + 2] = (positions[v + 1] - min[1]) * scale
    }
    const ux = t[3] - t[0], uy = t[4] - t[1], uz = t[5] - t[2]
    const vx = t[6] - t[0], vy = t[7] - t[1], vz = t[8] - t[2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const l = Math.hypot(nx, ny, nz) || 1
    view.setFloat32(o, nx / l, true)
    view.setFloat32(o + 4, ny / l, true)
    view.setFloat32(o + 8, nz / l, true)
    for (let k = 0; k < 9; k++) view.setFloat32(o + 12 + k * 4, t[k], true)
    o += 50
  }
  return new Uint8Array(bytes)
}
