// Núcleo da escultura: malha, pincéis e desfazer. Não depende da tela.
import { BufferAttribute, BufferGeometry, Sphere, Vector3 } from 'three'
import { INTERSECTED, MeshBVH, NOT_INTERSECTED } from 'three-mesh-bvh'

const MAX_UNDO = 60

/** Esfera fechada, feita de triângulos quase iguais (sem polos). */
export function buildSphere(subdivisions) {
  const t = (1 + Math.sqrt(5)) / 2
  const pts = [
    -1, t, 0, 1, t, 0, -1, -t, 0, 1, -t, 0,
    0, -1, t, 0, 1, t, 0, -1, -t, 0, 1, -t,
    t, 0, -1, t, 0, 1, -t, 0, -1, -t, 0, 1,
  ]
  let faces = [
    0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11,
    1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
    3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9,
    4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
  ]
  const project = (i) => {
    const o = i * 3
    const l = Math.hypot(pts[o], pts[o + 1], pts[o + 2])
    pts[o] /= l
    pts[o + 1] /= l
    pts[o + 2] /= l
  }
  for (let i = 0; i < 12; i++) project(i)

  for (let s = 0; s < subdivisions; s++) {
    const cache = new Map()
    const total = pts.length // só precisa ser maior que qualquer índice atual
    const middle = (a, b) => {
      const key = a < b ? a * total + b : b * total + a
      let m = cache.get(key)
      if (m === undefined) {
        m = pts.length / 3
        for (let k = 0; k < 3; k++) pts.push((pts[a * 3 + k] + pts[b * 3 + k]) / 2)
        project(m)
        cache.set(key, m)
      }
      return m
    }
    const next = []
    for (let i = 0; i < faces.length; i += 3) {
      const [a, b, c] = [faces[i], faces[i + 1], faces[i + 2]]
      const ab = middle(a, b)
      const bc = middle(b, c)
      const ca = middle(c, a)
      next.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca)
    }
    faces = next
  }
  return { positions: new Float32Array(pts), index: new Uint32Array(faces) }
}

export class SculptMesh {
  constructor({ positions, index }) {
    this.positions = positions
    this.index = index
    this.count = positions.length / 3
    this.normals = new Float32Array(positions.length)

    this.geometry = new BufferGeometry()
    this.geometry.setAttribute('position', new BufferAttribute(positions, 3))
    this.geometry.setAttribute('normal', new BufferAttribute(this.normals, 3))
    this.geometry.setIndex(new BufferAttribute(index, 1))
    // A BVH reordena os triângulos, então precisa vir antes da tabela de vizinhos.
    this.bvh = new MeshBVH(this.geometry)
    this.geometry.boundsTree = this.bvh

    this.#buildVertexFaces()

    this.mark = new Uint32Array(this.count)
    this.markId = 0
    this.weightA = new Float32Array(this.count)
    this.weightB = new Float32Array(this.count)
    this.strokeMark = new Uint32Array(this.count)
    this.strokeId = 0
    this.stroke = null
    this.undoStack = []
    this.redoStack = []

    this.dirty = new Uint8Array(this.count)
    this.dirtyList = []
    for (let v = 0; v < this.count; v++) this.#touch(v)
    this.flush()
  }

  #buildVertexFaces() {
    const { index, count } = this
    const start = new Uint32Array(count + 1)
    for (let i = 0; i < index.length; i++) start[index[i] + 1]++
    for (let v = 0; v < count; v++) start[v + 1] += start[v]
    const fill = start.slice()
    const faces = new Uint32Array(index.length)
    for (let i = 0; i < index.length; i++) faces[fill[index[i]]++] = (i / 3) | 0
    this.faceStart = start
    this.vertexFaces = faces
  }

  #touch(v) {
    if (!this.dirty[v]) {
      this.dirty[v] = 1
      this.dirtyList.push(v)
    }
  }

  /** Recalcula a luz (normais) do que mudou. Chamar uma vez por quadro. */
  flush() {
    if (!this.dirtyList.length) return false
    const { index, positions: p, normals: n, faceStart, vertexFaces } = this
    const id = ++this.markId
    const affected = []
    for (const v of this.dirtyList) {
      this.dirty[v] = 0
      for (let f = faceStart[v]; f < faceStart[v + 1]; f++) {
        for (let k = 0; k < 3; k++) {
          const w = index[vertexFaces[f] * 3 + k]
          if (this.mark[w] !== id) {
            this.mark[w] = id
            affected.push(w)
          }
        }
      }
    }
    this.dirtyList.length = 0
    for (const v of affected) {
      let nx = 0, ny = 0, nz = 0
      for (let f = faceStart[v]; f < faceStart[v + 1]; f++) {
        const i = vertexFaces[f] * 3
        const a = index[i] * 3, b = index[i + 1] * 3, c = index[i + 2] * 3
        const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
        const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
        nx += uy * vz - uz * vy
        ny += uz * vx - ux * vz
        nz += ux * vy - uy * vx
      }
      const l = Math.hypot(nx, ny, nz) || 1
      n[v * 3] = nx / l
      n[v * 3 + 1] = ny / l
      n[v * 3 + 2] = nz / l
    }
    this.geometry.attributes.position.needsUpdate = true
    this.geometry.attributes.normal.needsUpdate = true
    return true
  }

  /** Vértices dentro do pincel, com peso suave do centro até a borda. */
  #gather(center, radius, weights, nodes) {
    const sphere = new Sphere(center, radius)
    const { index, positions: p, mark } = this
    const id = ++this.markId
    const found = []
    const r2 = radius * radius
    this.bvh.shapecast({
      intersectsBounds: (box, isLeaf, score, depth, node) => {
        if (!sphere.intersectsBox(box)) return NOT_INTERSECTED
        nodes.add(node)
        return INTERSECTED
      },
      intersectsRange: (offset, count) => {
        for (let i = offset * 3, l = (offset + count) * 3; i < l; i++) {
          const v = index[i]
          if (mark[v] === id) continue
          mark[v] = id
          const dx = p[v * 3] - center.x
          const dy = p[v * 3 + 1] - center.y
          const dz = p[v * 3 + 2] - center.z
          const d2 = (dx * dx + dy * dy + dz * dz) / r2
          if (d2 < 1) {
            weights[v] = (1 - d2) * (1 - d2)
            found.push(v)
          }
        }
        return false
      },
    })
    return found
  }

  #areaNormal(vertices, weights) {
    const out = new Vector3()
    const n = this.normals
    for (const v of vertices) {
      const w = weights[v]
      out.x += n[v * 3] * w
      out.y += n[v * 3 + 1] * w
      out.z += n[v * 3 + 2] * w
    }
    return out.normalize()
  }

  beginStroke() {
    this.stroke = { vertices: [], before: [] }
    this.strokeId++
  }

  /**
   * Um toque do pincel.
   * brush: 'pull' | 'push' | 'smooth'; strength: 0 a 1; symmetry: espelha no eixo X.
   */
  dab(brush, center, radius, strength, symmetry) {
    if (!this.stroke || strength <= 0) return
    const { positions: p, weightA, weightB } = this
    const nodes = new Set()
    const sideA = this.#gather(center, radius, weightA, nodes)
    let sideB = []
    if (symmetry) {
      const mirrored = new Vector3(-center.x, center.y, center.z)
      sideB = this.#gather(mirrored, radius, weightB, nodes)
    }
    const all = sideA.slice()
    for (const v of sideB) if (weightA[v] === 0) all.push(v)
    if (!all.length) return

    const next = new Float32Array(all.length * 3)
    if (brush === 'smooth') {
      const { index, faceStart, vertexFaces } = this
      const k = Math.min(1, strength)
      all.forEach((v, i) => {
        let x = 0, y = 0, z = 0
        const from = faceStart[v], to = faceStart[v + 1]
        // Malha fechada: cada vizinho aparece em duas faces, então a média sai certa.
        for (let f = from; f < to; f++) {
          for (let c = 0; c < 3; c++) {
            const w = index[vertexFaces[f] * 3 + c]
            if (w === v) continue
            x += p[w * 3]
            y += p[w * 3 + 1]
            z += p[w * 3 + 2]
          }
        }
        const total = (to - from) * 2
        const w = Math.max(weightA[v], weightB[v]) * k
        next[i * 3] = p[v * 3] + (x / total - p[v * 3]) * w
        next[i * 3 + 1] = p[v * 3 + 1] + (y / total - p[v * 3 + 1]) * w
        next[i * 3 + 2] = p[v * 3 + 2] + (z / total - p[v * 3 + 2]) * w
      })
    } else {
      const amount = (brush === 'push' ? -1 : 1) * radius * 0.12 * strength
      const na = this.#areaNormal(sideA, weightA)
      const nb = this.#areaNormal(sideB, weightB)
      all.forEach((v, i) => {
        const a = weightA[v], b = weightB[v]
        // No meio os dois lados se encontram: mistura em vez de somar, pra não criar crista.
        const s = (amount * Math.max(a, b)) / (a + b)
        next[i * 3] = p[v * 3] + (na.x * a + nb.x * b) * s
        next[i * 3 + 1] = p[v * 3 + 1] + (na.y * a + nb.y * b) * s
        next[i * 3 + 2] = p[v * 3 + 2] + (na.z * a + nb.z * b) * s
      })
    }

    const { stroke, strokeMark, strokeId } = this
    all.forEach((v, i) => {
      const o = v * 3
      if (strokeMark[v] !== strokeId) {
        strokeMark[v] = strokeId
        stroke.vertices.push(v)
        stroke.before.push(p[o], p[o + 1], p[o + 2])
      }
      p[o] = next[i * 3]
      p[o + 1] = next[i * 3 + 1]
      p[o + 2] = next[i * 3 + 2]
      weightA[v] = 0
      weightB[v] = 0
      this.#touch(v)
    })
    this.bvh.refit(nodes)
  }

  endStroke() {
    const s = this.stroke
    this.stroke = null
    if (!s || !s.vertices.length) return
    this.undoStack.push({ vertices: Uint32Array.from(s.vertices), values: Float32Array.from(s.before) })
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift()
    this.redoStack.length = 0
  }

  undo() {
    return this.#swap(this.undoStack, this.redoStack)
  }

  redo() {
    return this.#swap(this.redoStack, this.undoStack)
  }

  #swap(from, to) {
    if (this.stroke || !from.length) return false
    const { vertices, values } = from.pop()
    const p = this.positions
    const other = new Float32Array(values.length)
    for (let i = 0; i < vertices.length; i++) {
      const o = vertices[i] * 3
      for (let k = 0; k < 3; k++) {
        other[i * 3 + k] = p[o + k]
        p[o + k] = values[i * 3 + k]
      }
      this.#touch(vertices[i])
    }
    to.push({ vertices, values: other })
    this.bvh.refit()
    return true
  }
}
