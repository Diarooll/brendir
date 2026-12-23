// Núcleo da escultura: malha, pincéis e desfazer. Não depende da tela.
import { Box3, BufferAttribute, BufferGeometry, DoubleSide, Matrix4, Ray, Sphere, Triangle, Vector3 } from 'three'
import { INTERSECTED, MeshBVH, NOT_INTERSECTED } from 'three-mesh-bvh'

import { FUR } from './remesh.js'

const MAX_UNDO = 60
const MAX_UNDO_BYTES = 256e6 // malhas inteiras guardadas no desfazer
const MAX_VERTICES = 400000 // daí pra cima não cria mais detalhe sozinho
const MASK_SHADE = 0.62 // quanto a área protegida escurece

export const BRUSHES = ['pull', 'push', 'smooth', 'grab', 'inflate', 'clay', 'crease', 'flatten', 'mask', 'unmask', 'fur', 'shave', 'comb', 'paint', 'unpaint']
/** Pincéis que esticam a malha: depois de cada toque os pontos se espalham, pra ela não dobrar. */
const SPREADS = ['pull', 'inflate', 'clay', 'crease']
const SLIDE = 0.5
/** Pincéis que levantam sempre a mesma área, medida na forma de quando o traço começou. */
const LIFTS = ['pull', 'clay']
/** Pincéis que mexem na cor e no pelo, sem mudar a forma. */
export const COAT_BRUSHES = ['fur', 'shave', 'comb', 'paint', 'unpaint']
const SIZES = { move: 3, mask: 1, fur: FUR }
const OPPOSITE = { pull: 'push', push: 'pull', mask: 'unmask', unmask: 'mask', fur: 'shave', shave: 'fur', paint: 'unpaint', unpaint: 'paint' }
/** Pincel usado com a borracha da caneta ou com Alt. */
export const oppositeOf = (brush) => OPPOSITE[brush] ?? brush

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

let nextMeshId = 1

/** Lista numérica que cresce, sem o peso de uma lista comum. */
class Growing {
  constructor(data, room = data.length + 60000) {
    this.data = new data.constructor(room)
    this.data.set(data)
    this.length = data.length
  }

  push(...values) {
    if (this.length + values.length > this.data.length) {
      const bigger = new this.data.constructor(this.data.length * 2)
      bigger.set(this.data)
      this.data = bigger
    }
    for (const value of values) this.data[this.length++] = value
  }

  get done() {
    return this.data.slice(0, this.length)
  }
}

/** Quanto a camada pesa agora na forma. */
const amount = (layer) => (layer.visible ? layer.weight : 0)

/**
 * positions é sempre a forma final: base + soma de cada camada × intensidade.
 * Uma camada é { name, weight, visible, data }, com data guardando os deslocamentos.
 */
export class SculptMesh {
  constructor(mesh) {
    this.geometry = new BufferGeometry()
    this.undoStack = []
    this.redoStack = []
    this.stroke = null
    this.#loadMesh(mesh)
  }

  /** Troca a malha (ex.: depois de refazer), podendo desfazer. */
  replace(mesh) {
    this.#remember({ kind: 'mesh', mesh: this.data })
    this.#loadMesh(mesh)
  }

  #loadMesh(mesh) {
    this.#setMesh(mesh)
    // Malha nova sem camadas: o que havia nelas já está somado na forma.
    this.layers = mesh.layers ?? []
    this.active = mesh.active ?? -1 // -1 é a base
    // Só nas cabeças prontas: { eyes, matrix, worn }, pra saber onde furar os olhos da máscara.
    this.head = mesh.head ?? null
  }

  get activeLayer() {
    return this.layers[this.active] ?? null
  }

  /** Dá pra esculpir se a camada escolhida estiver aparecendo. */
  get canSculpt() {
    return !this.activeLayer || amount(this.activeLayer) >= 0.05
  }

  /** Muda a forma pra refletir a lista nova. Não mexe no histórico. */
  applyLayers(layers, active = this.active) {
    const change = new Map()
    for (const l of this.layers) change.set(l.data, -amount(l))
    for (const l of layers) change.set(l.data, (change.get(l.data) ?? 0) + amount(l))
    const p = this.positions
    let moved = false
    for (const [data, k] of change) {
      if (!k) continue
      for (let i = 0; i < data.length; i += 3) {
        if (!data[i] && !data[i + 1] && !data[i + 2]) continue
        p[i] += data[i] * k
        p[i + 1] += data[i + 1] * k
        p[i + 2] += data[i + 2] * k
        this.#touch(i / 3)
        moved = true
      }
    }
    if (moved) this.bvh.refit()
    this.layers = layers
    this.active = active
  }

  /** Igual, mas podendo desfazer. before: estado antigo, se a mudança já vinha sendo mostrada. */
  setLayers(layers, active = this.active, before = this.layerState) {
    this.applyLayers(layers, active)
    this.#remember({ kind: 'layers', ...before })
  }

  get layerState() {
    return { layers: this.layers, active: this.active }
  }

  addLayer(name) {
    this.setLayers([...this.layers, { name, weight: 1, visible: true, data: new Float32Array(this.positions.length) }], this.layers.length)
  }

  changeLayer(at, change, before) {
    this.setLayers(this.layers.map((l, i) => (i === at ? { ...l, ...change } : l)), this.active, before)
  }

  removeLayer(at) {
    this.setLayers(this.layers.filter((_, i) => i !== at), Math.min(at, this.layers.length - 2))
  }

  /** Soma a camada na base: a forma não muda, só a lista. */
  bakeLayer(at) {
    this.#remember({ kind: 'bake', ...this.layerState })
    this.layers = this.layers.filter((_, i) => i !== at)
    this.active = Math.min(at, this.layers.length) - 1
  }

  /** Volta a forma pra estas posições, sem histórico nem máscara. */
  reset(positions) {
    this.positions.set(positions)
    this.mask.fill(0)
    if (this.fur) for (let i = 0; i < this.fur.length; i += FUR) this.fur[i] = this.fur[i + 7] = 0
    this.furVersion++
    this.stroke = null
    this.undoStack.length = this.redoStack.length = 0
    for (let v = 0; v < this.count; v++) this.#touch(v)
    this.bvh.refit()
    this.flush()
  }

  /** Move, gira ou escala a peça de vez, podendo desfazer. */
  transform(matrix) {
    const positions = this.positions.slice()
    const point = new Vector3()
    for (let i = 0; i < positions.length; i += 3) point.fromArray(positions, i).applyMatrix4(matrix).toArray(positions, i)
    // As camadas guardam deslocamentos: giram e escalam, mas não saem do lugar.
    const linear = matrix.clone().setPosition(0, 0, 0)
    const layers = this.layers.map((l) => {
      const data = l.data.slice()
      for (let i = 0; i < data.length; i += 3) point.fromArray(data, i).applyMatrix4(linear).toArray(data, i)
      return { ...l, data }
    })
    const fur = this.fur?.slice()
    if (fur)
      for (let i = 1; i < fur.length; i += FUR) point.fromArray(fur, i).applyMatrix4(linear).normalize().toArray(fur, i)
    const head = this.head && { ...this.head, matrix: matrix.clone().multiply(new Matrix4().fromArray(this.head.matrix)).toArray() }
    this.replace({ positions, index: this.index.slice(), mask: this.mask.slice(), fur, layers, active: this.active, head })
  }

  get data() {
    return { positions: this.positions, index: this.index, mask: this.mask, fur: this.fur, head: this.head, grain: this.grain, ...this.layerState }
  }

  #setMesh({ positions, index, mask, fur, grain }) {
    this.positions = positions
    this.index = index
    const count = (this.count = positions.length / 3)
    this.mask = mask ?? new Float32Array(count)
    this.normals = new Float32Array(positions.length)
    this.colors = new Uint8Array(positions.length)
    this.fur = fur ?? null // pelo e cor de cada ponto (ver FUR)
    this.skin = new Uint8Array(count * 4)
    this.meshId = nextMeshId++
    this.shapeVersion = (this.shapeVersion ?? 0) + 1
    this.furVersion = (this.furVersion ?? 0) + 1

    this.geometry.dispose()
    this.geometry.setAttribute('position', new BufferAttribute(positions, 3))
    this.geometry.setAttribute('normal', new BufferAttribute(this.normals, 3))
    this.geometry.setAttribute('color', new BufferAttribute(this.colors, 3, true))
    this.geometry.setAttribute('skin', new BufferAttribute(this.skin, 4, true))
    this.geometry.setIndex(new BufferAttribute(index, 1))
    // A BVH reordena os triângulos, então precisa vir antes da tabela de vizinhos.
    this.bvh = new MeshBVH(this.geometry)
    this.geometry.boundsTree = this.bvh
    this.#buildVertexFaces()

    this.mark = new Uint32Array(count)
    this.markId = 0
    this.weightA = new Float32Array(count)
    this.weightB = new Float32Array(count)
    this.strokeMark = new Uint32Array(count)
    this.strokeId = 0
    this.dirty = new Uint8Array(count)
    this.dirtyList = []
    for (let v = 0; v < count; v++) this.#touch(v)

    let total = 0
    for (let i = 0; i < index.length; i += 3) total += this.#edge(index[i], index[i + 1])
    this.averageEdge = total / (index.length / 3)
    this.grain = grain ?? this.averageEdge // tamanho normal dos triângulos, antes de criar detalhe
    this.flush()
  }

  #edge(a, b) {
    const p = this.positions
    return Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2])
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
      this.colors.fill(255 * (1 - this.mask[v] * MASK_SHADE), v * 3, v * 3 + 3)
      if (this.fur) this.#paintSkin(v)
    }
    this.shapeVersion++
    if (this.fur) this.geometry.attributes.skin.needsUpdate = true
    this.geometry.attributes.color.needsUpdate = true
    this.geometry.attributes.position.needsUpdate = true
    this.geometry.attributes.normal.needsUpdate = true
    return true
  }

  #paintSkin(v) {
    const { fur, skin } = this
    for (let k = 0; k < 3; k++) skin[v * 4 + k] = fur[v * FUR + 4 + k] * 255
    skin[v * 4 + 3] = fur[v * FUR + 7] * 255
  }

  /** O pelo só ocupa memória depois que alguém usa. */
  #ensureFur() {
    if (this.fur) return
    this.fur = new Float32Array(this.count * FUR)
    for (let v = 0; v < this.count; v++) {
      this.fur.set([0, 0, -0.5, -0.8, 1, 1, 1, 0], v * FUR)
      this.#paintSkin(v)
    }
  }

  /** Muda o pelo da peça inteira: fn recebe (fur, posição na lista, vértice). */
  changeFur(fn) {
    this.#ensureFur()
    this.beginStroke()
    for (let v = 0; v < this.count; v++) {
      this.#record('fur', v)
      fn(this.fur, v * FUR, v)
      this.#touch(v)
    }
    this.furVersion++
    return this.endStroke()
  }

  /** color: [r, g, b]; move: pra onde a caneta andou (pode faltar no primeiro toque). */
  #paintCoat(brush, all, strength, { color, move }) {
    const { fur, weightA, weightB, mask } = this
    for (const v of all) {
      this.#record('fur', v)
      const a = weightA[v], b = weightB[v], o = v * FUR
      const w = Math.min(1, 2 * Math.max(a, b)) * Math.min(1, strength) * (1 - mask[v]) * 0.45
      if (brush === 'shave') fur[o] = Math.max(0, fur[o] - w)
      else if (brush === 'unpaint') fur[o + 7] *= 1 - w
      else if (brush === 'comb') {
        if (!move) continue
        const side = (a - b) / (a + b) // do outro lado da simetria, X ao contrário
        const to = [move.x * side, move.y, move.z]
        for (let c = 0; c < 3; c++) fur[o + 1 + c] += (to[c] - fur[o + 1 + c]) * w
      } else if (w > 0) {
        // Tinta nova por cima da que já estava.
        const old = fur[o + 7] * (1 - w), total = old + w
        for (let c = 0; c < 3; c++) fur[o + 4 + c] = (fur[o + 4 + c] * old + color[c] * w) / total
        fur[o + 7] = total
        if (brush === 'fur' && fur[o] < 1) fur[o] = Math.min(1, fur[o] + w)
      }
    }
    this.furVersion++
  }

  /**
   * Vértices dentro do pincel, com peso suave do centro até a borda.
   * facing: ignora o lado de trás, pra não deformar os dois lados de uma orelha fina.
   */
  #gather(center, radius, weights, nodes, facing) {
    const sphere = new Sphere(center, radius)
    const { index, positions: p, normals: n, mark } = this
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
          const o = v * 3
          const dx = p[o] - center.x, dy = p[o + 1] - center.y, dz = p[o + 2] - center.z
          const d2 = (dx * dx + dy * dy + dz * dz) / r2
          if (d2 >= 1) continue
          let w = (1 - d2) * (1 - d2)
          if (facing) {
            const dot = n[o] * facing.x + n[o + 1] * facing.y + n[o + 2] * facing.z
            w *= Math.min(1, Math.max(0, dot * 2 + 1))
          }
          if (w > 0) {
            weights[v] = w
            found.push(v)
          }
        }
        return false
      },
    })
    return found
  }

  /**
   * Área do Puxar e da Argila, medida na forma de quando o traço começou. O que estava embaixo do círculo
   * sobe junto, por mais que o bico cresça, e nada fora dele se mexe, nem com a caneta tremendo.
   * hardness: 0 sobe em morro suave; 1 sobe quase reto, com o topo largo.
   */
  #liftArea({ center, radius, symmetry, hardness = 0.5, ray }) {
    const rest = (this.stroke.rest ??= this.#restShape())
    const flip = (v) => new Vector3(-v.x, v.y, v.z)
    const make = (touch, weights) => {
      const vertices = this.#flood(touch, radius, hardness, weights)
      const plane = { center: touch.point, normal: new Vector3(), middle: new Vector3() }
      const n = rest.normals, p = this.positions, q = rest.positions
      const risen = new Vector3()
      let total = 0
      for (const v of vertices) {
        plane.normal.x += n[v * 3] * weights[v]
        plane.normal.y += n[v * 3 + 1] * weights[v]
        plane.normal.z += n[v * 3 + 2] * weights[v]
        plane.middle.x += p[v * 3] * weights[v]
        plane.middle.y += p[v * 3 + 1] * weights[v]
        plane.middle.z += p[v * 3 + 2] * weights[v]
        risen.x += (p[v * 3] - q[v * 3]) * weights[v]
        risen.y += (p[v * 3 + 1] - q[v * 3 + 1]) * weights[v]
        risen.z += (p[v * 3 + 2] - q[v * 3 + 2]) * weights[v]
        total += weights[v]
      }
      plane.normal.normalize()
      if (total) plane.middle.divideScalar(total)
      // Um traço só sobe até um limite, que cresce com a força; chegando perto, vai parando.
      const top = radius * (0.15 + 4.6 * hardness ** 1.5)
      plane.left = Math.min(1, Math.max(0, 2 - (2 * risen.dot(plane.normal)) / (total || 1) / top))
      return { vertices, plane }
    }
    let touch = this.#restPoint(center)
    // O bico cresce inclinado e a caneta escorrega pela lateral dele: por isso vale o que estava
    // embaixo dela no começo. Só se isso ficou longe (seguindo a ponta) vale o que ela toca agora.
    const under = ray && rest.bvh.raycastFirst(ray)
    if (under) {
      const first = this.#cornerOf(under.faceIndex, under.point, rest.positions)
      const from = rest.around ?? first.point
      const away = first.point.distanceTo(from)
      if (away < radius * 1.5 || away <= touch.point.distanceTo(from)) touch = first
    }
    rest.around ??= touch.point.clone()
    rest.around.lerp(touch.point, 0.2)
    const a = make(touch, this.weightA)
    let b = { vertices: [], plane: a.plane }
    if (symmetry) {
      const across = flip(touch.point)
      const { faceIndex, point } = rest.bvh.closestPointToPoint(across)
      const other = this.#cornerOf(faceIndex, point, rest.positions)
      // Forma igual dos dois lados: espelha certinho, sem depender do triângulo encontrado.
      if (point.distanceTo(across) < radius * 0.02) {
        other.point = across
        other.normal = flip(touch.normal)
      }
      b = make(other, this.weightB)
    }
    const all = a.vertices.slice()
    for (const v of b.vertices) if (this.weightA[v] === 0) all.push(v)
    return { all, nodes: this.#nodesAround(all), a: a.plane, b: b.plane }
  }

  /** Cópia da forma no começo do traço, com a própria BVH pra saber o que estava embaixo da caneta. */
  #restShape() {
    this.flush()
    const positions = this.positions.slice()
    const shape = new BufferGeometry()
    shape.setAttribute('position', new BufferAttribute(positions, 3))
    shape.setIndex(this.geometry.index)
    const bvh = MeshBVH.deserialize(MeshBVH.serialize(this.bvh), shape, { setIndex: false })
    return { positions, normals: this.normals.slice(), bvh, around: null }
  }

  /** Onde estava, no começo do traço, o ponto da superfície que a caneta toca agora. */
  #restPoint(at) {
    const { faceIndex, point } = this.bvh.closestPointToPoint(at)
    return this.#cornerOf(faceIndex, point, this.positions)
  }

  /** Leva um ponto de um triângulo pra forma do começo do traço. from: posições de onde o ponto veio. */
  #cornerOf(face, at, from) {
    const { rest } = this.stroke
    const corners = [0, 1, 2].map((k) => this.index[face * 3 + k])
    const share = Triangle.getBarycoord(at, ...corners.map((v) => new Vector3().fromArray(from, v * 3)), new Vector3())?.toArray() ?? [1, 0, 0]
    const blend = (list) => corners.reduce((sum, v, k) => sum.addScaledVector(new Vector3().fromArray(list, v * 3), share[k]), new Vector3())
    return { start: corners[share.indexOf(Math.max(...share))], point: blend(rest.positions), normal: blend(rest.normals).normalize() }
  }

  /** Segue a superfície a partir do toque, até a borda do círculo. */
  #flood({ start, point, normal }, radius, hardness, weights) {
    const { index, mark, faceStart, vertexFaces, stroke: { rest: { positions: p, normals: n } } } = this
    const id = ++this.markId
    const found = []
    const flat = hardness * 0.6, power = 3 - hardness
    const visit = (v) => {
      if (mark[v] === id) return
      mark[v] = id
      const o = v * 3
      const d = Math.hypot(p[o] - point.x, p[o + 1] - point.y, p[o + 2] - point.z) / radius
      if (d >= 1) return
      const facing = Math.min(1, (n[o] * normal.x + n[o + 1] * normal.y + n[o + 2] * normal.z) * 2 + 1)
      if (facing <= 0) return // lado de trás
      const x = Math.max(0, d - flat) / (1 - flat)
      weights[v] = Math.pow(1 - x * x, power) * facing
      found.push(v)
    }
    visit(start)
    for (let i = 0; i < found.length; i++)
      for (let f = faceStart[found[i]]; f < faceStart[found[i] + 1]; f++)
        for (let k = 0; k < 3; k++) visit(index[vertexFaces[f] * 3 + k])
    return found
  }

  /** Partes da BVH que precisam ser atualizadas quando estes vértices andam. */
  #nodesAround(vertices) {
    const nodes = new Set(), area = new Box3(), point = new Vector3()
    for (const v of vertices) area.expandByPoint(point.fromArray(this.positions, v * 3))
    if (vertices.length)
      this.bvh.shapecast({
        intersectsBounds: (box, isLeaf, score, depth, node) => {
          if (!area.intersectsBox(box)) return NOT_INTERSECTED
          nodes.add(node)
          return INTERSECTED
        },
        intersectsRange: () => false,
      })
    return nodes
  }

  /** Reúne os dois lados do pincel (o segundo só existe com simetria). */
  #area({ center, normal, radius, symmetry }, wholeShape) {
    const nodes = new Set()
    const flip = (v) => new Vector3(-v.x, v.y, v.z)
    const make = (c, n, weights) => {
      const vertices = this.#gather(c, radius, weights, nodes, wholeShape ? null : n)
      const plane = { center: c, normal: new Vector3(), middle: new Vector3() }
      let total = 0
      for (const v of vertices) {
        const w = weights[v], o = v * 3
        plane.normal.x += this.normals[o] * w
        plane.normal.y += this.normals[o + 1] * w
        plane.normal.z += this.normals[o + 2] * w
        plane.middle.x += this.positions[o] * w
        plane.middle.y += this.positions[o + 1] * w
        plane.middle.z += this.positions[o + 2] * w
        total += w
      }
      plane.normal.normalize()
      if (total) plane.middle.divideScalar(total)
      return { vertices, plane }
    }
    const a = make(center, normal, this.weightA)
    const b = symmetry ? make(flip(center), flip(normal), this.weightB) : { vertices: [], plane: a.plane }
    const all = a.vertices.slice()
    for (const v of b.vertices) if (this.weightA[v] === 0) all.push(v)
    return { all, nodes, a: a.plane, b: b.plane, sides: [a.vertices, b.vertices] }
  }

  #release(vertices) {
    for (const v of vertices) {
      this.weightA[v] = 0
      this.weightB[v] = 0
    }
  }

  beginStroke() {
    this.stroke = { kind: null, vertices: [], before: [], grab: null, rest: null }
    this.strokeId++
  }

  /** Guarda como o vértice estava antes do traço, uma vez só. */
  #record(kind, v) {
    const { stroke } = this
    stroke.kind = kind
    if (this.strokeMark[v] === this.strokeId) return
    this.strokeMark[v] = this.strokeId
    stroke.vertices.push(v)
    const size = SIZES[kind], from = this.#target(kind)
    for (let k = 0; k < size; k++) stroke.before.push(from[v * size + k])
  }

  #target(kind) {
    return { move: this.positions, mask: this.mask, fur: this.fur }[kind]
  }

  /**
   * Um toque do pincel.
   * at: { center, normal, radius, symmetry, hardness (força escolhida, 0 a 1) e ray (caneta) }; strength: 0 a 1 (pode passar um pouco).
   */
  dab(brush, at, strength) {
    if (!this.stroke || strength <= 0) return
    if (COAT_BRUSHES.includes(brush)) this.#ensureFur()
    const area = LIFTS.includes(brush) ? this.#liftArea(at) : this.#area(at, brush === 'smooth')
    const { all, nodes } = area
    if (!all.length) return
    if (brush === 'mask' || brush === 'unmask') this.#paintMask(all, brush === 'mask' ? strength : -strength)
    else if (COAT_BRUSHES.includes(brush)) this.#paintCoat(brush, all, strength, at)
    else {
      for (const v of all) this.#record('move', v)
      if (brush === 'smooth') {
        this.#level(area, at, strength)
        this.#smooth(all, at.radius, Math.min(1, strength))
      }
      else this.#displace(brush, area, at.radius, strength, at.hardness)
      // Assenta a malha a cada toque, pra ela não amassar nem dobrar.
      if (brush === 'push') this.#smooth(all, at.radius, Math.min(1, strength))
      else if (SPREADS.includes(brush)) this.#smooth(all, at.radius, Math.min(1, strength), SLIDE)
      this.bvh.refit(nodes)
    }
    for (const v of all) this.#touch(v)
    this.#release(all)
  }

  #paintMask(all, amount) {
    const { mask, weightA, weightB } = this
    for (const v of all) {
      this.#record('mask', v)
      const w = Math.min(1, 2 * Math.max(weightA[v], weightB[v]))
      mask[v] = Math.min(1, Math.max(0, mask[v] + amount * w * 0.5))
    }
  }

  /** slide: 0 alisa; perto de 1 só espalha os pontos pela superfície, quase sem mudar a forma. */
  #smooth(all, radius, strength, slide = 0) {
    const { positions: p, normals: n, index, faceStart, vertexFaces, weightA, weightB, mask } = this
    // Malha mais fina precisa de mais passadas pra alisar a mesma coisa.
    const passes = Math.min(4, Math.max(1, Math.round(radius / this.averageEdge / 12)))
    const next = new Float32Array(all.length * 3)
    for (let pass = 0; pass < passes; pass++) {
      for (let i = 0; i < all.length; i++) {
        const v = all[i], o = v * 3
        let x = 0, y = 0, z = 0
        const from = faceStart[v], to = faceStart[v + 1]
        // Malha fechada: cada vizinho aparece em duas faces, então a média sai certa.
        for (let f = from; f < to; f++)
          for (let c = 0; c < 3; c++) {
            const w = index[vertexFaces[f] * 3 + c] * 3
            if (w === o) continue
            x += p[w]
            y += p[w + 1]
            z += p[w + 2]
          }
        const total = (to - from) * 2
        const w = Math.max(weightA[v], weightB[v]) * strength * (1 - mask[v])
        const dx = x / total - p[o], dy = y / total - p[o + 1], dz = z / total - p[o + 2]
        const lift = (dx * n[o] + dy * n[o + 1] + dz * n[o + 2]) * slide
        next[i * 3] = p[o] + (dx - n[o] * lift) * w
        next[i * 3 + 1] = p[o + 1] + (dy - n[o + 1] * lift) * w
        next[i * 3 + 2] = p[o + 2] + (dz - n[o + 2] * lift) * w
      }
      for (let i = 0; i < all.length; i++) {
        const o = all[i] * 3
        p[o] = next[i * 3]
        p[o + 1] = next[i * 3 + 1]
        p[o + 2] = next[i * 3 + 2]
      }
    }
  }

  /**
   * Alisa na escala do pincel: leva cada ponto pra média da região em volta dele.
   * A média entre vizinhos (#smooth) só tira marcas do tamanho dos triângulos; esta tira o relevo.
   */
  #level({ sides }, { center, normal, radius }, strength) {
    const { positions: p, normals: n, mask } = this
    const CELLS = 14, cell = radius / 5, reach2 = (radius * 0.3) ** 2
    const power = Math.min(0.9, strength * strength * 0.35)
    const moves = sides.map((vertices, side) => {
      const move = new Float32Array(vertices.length * 3)
      const weights = side ? this.weightB : this.weightA
      const mirror = side ? -1 : 1 // do outro lado tudo em X ao contrário, pra ficar igualzinho
      // Junta os pontos em quadradinhos. Frente e verso de uma orelha fina ficam separados.
      const cells = new Float64Array(CELLS ** 3 * 2 * 7) // posição, normal e quantos são
      const home = new Int32Array(vertices.length)
      vertices.forEach((v, i) => {
        const o = v * 3
        const x = Math.floor((p[o] * mirror - center.x) / cell) + 7
        const y = Math.floor((p[o + 1] - center.y) / cell) + 7
        const z = Math.floor((p[o + 2] - center.z) / cell) + 7
        const back = n[o] * mirror * normal.x + n[o + 1] * normal.y + n[o + 2] * normal.z < 0 ? 1 : 0
        const at = (home[i] = (((x * CELLS + y) * CELLS + z) * 2 + back) * 7)
        for (let k = 0; k < 3; k++) {
          cells[at + k] += p[o + k]
          cells[at + 3 + k] += n[o + k]
        }
        cells[at + 6]++
      })
      const used = [...new Set(home)]
      for (const at of used) for (let k = 0; k < 6; k++) cells[at + k] /= cells[at + 6]
      // Vizinhos de cada quadradinho em uso.
      const around = new Map(used.map((at) => {
        const list = []
        for (let x = -1; x <= 1; x++)
          for (let y = -1; y <= 1; y++)
            for (let z = -1; z <= 1; z++) {
              const near = at + ((x * CELLS + y) * CELLS + z) * 14
              if (cells[near + 6]) list.push(near)
            }
        return [at, list]
      }))
      for (let i = 0; i < vertices.length; i++) {
        const v = vertices[i], o = v * 3
        const px = p[o], py = p[o + 1], pz = p[o + 2]
        let tx = 0, ty = 0, tz = 0, nx = 0, ny = 0, nz = 0, total = 0
        for (const at of around.get(home[i])) {
          const dx = cells[at] - px, dy = cells[at + 1] - py, dz = cells[at + 2] - pz
          const d = (dx * dx + dy * dy + dz * dz) / reach2
          if (d >= 1) continue
          const w = (1 - d) * (1 - d) * cells[at + 6]
          tx += dx * w
          ty += dy * w
          tz += dz * w
          nx += cells[at + 3] * w
          ny += cells[at + 4] * w
          nz += cells[at + 5] * w
          total += w
        }
        const size2 = nx * nx + ny * ny + nz * nz
        if (!total || size2 < 1e-12) continue
        // Só sobe ou desce: os pontos não escorregam pro centro do pincel.
        const lift = ((tx * nx + ty * ny + tz * nz) / total / size2) * weights[v] * power * (1 - mask[v])
        move[i * 3] = nx * lift
        move[i * 3 + 1] = ny * lift
        move[i * 3 + 2] = nz * lift
      }
      return move
    })
    sides.forEach((vertices, side) => {
      const move = moves[side]
      vertices.forEach((v, i) => {
        // No meio, onde os dois lados se cruzam, vale a média.
        const k = this.weightA[v] && this.weightB[v] ? 0.5 : 1
        for (let c = 0; c < 3; c++) p[v * 3 + c] += move[i * 3 + c] * k
      })
    })
  }

  #displace(brush, { all, a, b }, radius, strength, hardness = 0.5) {
    const { positions: p, normals: n, weightA, weightB, mask } = this
    const step = radius * 0.12 * strength
    const soft = Math.min(1, strength * 0.5)
    const room = brush === 'push' ? Math.min(...[...new Set([a, b])].map((plane) => this.#room(plane, radius))) : 0
    // Um traço do Empurrar só desce até um limite, que cresce com a força, como no Puxar.
    const rest = brush === 'push' && (this.stroke.rest ??= this.#restShape()).positions
    const deepest = radius * (0.15 + 2.2 * hardness ** 1.5)
    const out = [0, 0, 0]
    const height = (o, plane) =>
      (p[o] - plane.middle.x) * plane.normal.x +
      (p[o + 1] - plane.middle.y) * plane.normal.y +
      (p[o + 2] - plane.middle.z) * plane.normal.z
    // Soma em "out" o movimento que um lado do pincel pede, multiplicado por k.
    const along = (plane, amount) => {
      out[0] += plane.normal.x * amount
      out[1] += plane.normal.y * amount
      out[2] += plane.normal.z * amount
    }
    const add = {
      pull: (o, w, plane) => along(plane, step * w * plane.left),
      // Só rebaixa o que está acima de um plano logo abaixo da superfície (como no Nomad):
      // a ponta desce primeiro e o fundo fica parado, então a forma não vira do avesso.
      push: (o, w, plane) => {
        const extra = height(o, plane) + radius * 0.17 * strength
        if (extra <= 0) return
        const { x, y, z } = plane.normal
        const sunk = (rest[o] - p[o]) * x + (rest[o + 1] - p[o + 1]) * y + (rest[o + 2] - p[o + 2]) * z
        const left = Math.min(1, Math.max(0, 2 - (2 * sunk) / deepest))
        along(plane, -Math.min(extra * Math.min(1, strength), radius * 0.115 * strength, room) * w * left)
      },
      inflate: (o, w) => {
        for (let k = 0; k < 3; k++) out[k] += n[o + k] * step * 0.8 * w
      },
      // Preenche até um plano um pouco acima: cria camadas, como argila de verdade.
      clay: (o, w, plane) => {
        const missing = radius * 0.14 * Math.min(1.5, strength) - height(o, plane)
        if (missing > 0) along(plane, Math.min(missing, step * 1.6) * w)
      },
      flatten: (o, w, plane) => along(plane, -height(o, plane) * soft * w),
      // Afunda uma linha fina e junta as bordas.
      crease: (o, w, plane) => {
        along(plane, -step * 1.1 * w * w * w)
        const dx = plane.center.x - p[o], dy = plane.center.y - p[o + 1], dz = plane.center.z - p[o + 2]
        const d = dx * plane.normal.x + dy * plane.normal.y + dz * plane.normal.z
        const k = 0.12 * soft * w * w
        out[0] += (dx - plane.normal.x * d) * k
        out[1] += (dy - plane.normal.y * d) * k
        out[2] += (dz - plane.normal.z * d) * k
      },
    }[brush]
    const levels = brush === 'flatten' || brush === 'clay'
    for (const v of all) {
      const wa = weightA[v], wb = weightB[v], o = v * 3
      out[0] = out[1] = out[2] = 0
      // No meio os dois lados se somam, senão um traço que cruza o centro deixa uma parede ali.
      // Os que nivelam até um plano não podem passar dele.
      const k = levels ? 1 / Math.max(1, wa + wb) : 1
      if (wa) add(o, wa * k, a)
      if (wb) add(o, wb * k, b)
      const free = 1 - mask[v]
      p[o] += out[0] * free
      p[o + 1] += out[1] * free
      p[o + 2] += out[2] * free
    }
  }

  /** Quanto dá pra empurrar de uma vez sem encostar na parede de trás. */
  #room({ center, normal }, radius) {
    const back = normal.clone().negate()
    const side = new Vector3(back.y, back.z, back.x).cross(back).normalize()
    const up = back.clone().cross(side)
    let room = Infinity
    for (const [x, y] of [[0, 0], [0.35, 0], [-0.35, 0], [0, 0.35], [0, -0.35]]) {
      const from = center.clone().addScaledVector(side, x * radius).addScaledVector(up, y * radius).addScaledVector(normal, radius * 0.5)
      const hits = this.bvh.raycast(new Ray(from, back), DoubleSide).sort((p, q) => p.distance - q.distance)
      const front = hits.findIndex((h) => h.face.normal.dot(back) < 0)
      if (front < 0) continue
      const exit = hits.slice(front + 1).find((h) => h.face.normal.dot(back) > 0)
      if (exit) room = Math.min(room, Math.max(0, exit.distance - hits[front].distance - radius * 0.3) * 0.25)
    }
    return room
  }

  /** Agarrar: escolhe a região no começo do traço... */
  beginGrab(at) {
    const { all, nodes } = this.#area(at, true)
    for (const v of all) this.#record('move', v)
    const share = new Float32Array(all.length * 2)
    all.forEach((v, i) => {
      const wa = this.weightA[v], wb = this.weightB[v]
      const k = (Math.max(wa, wb) / (wa + wb)) * (1 - this.mask[v])
      share[i * 2] = wa * k
      share[i * 2 + 1] = wb * k
    })
    this.#release(all)
    this.stroke.grab = { all, nodes, share, radius: at.radius }
  }

  /** ...e leva a região junto com a caneta. delta é contado desde o começo. */
  moveGrab(delta) {
    const { grab, before } = this.stroke
    const p = this.positions
    for (let i = 0; i < grab.all.length; i++) {
      const o = grab.all[i] * 3, wa = grab.share[i * 2], wb = grab.share[i * 2 + 1]
      p[o] = before[i * 3] + delta.x * (wa - wb)
      p[o + 1] = before[i * 3 + 1] + delta.y * (wa + wb)
      p[o + 2] = before[i * 3 + 2] + delta.z * (wa + wb)
      this.#touch(grab.all[i])
    }
    this.bvh.refit(grab.nodes)
  }

  /** Depois de agarrar, espalha os pontos do pedaço esticado. */
  #settle({ all, nodes, share, radius }) {
    this.flush() // as normais precisam estar em dia
    all.forEach((v, i) => {
      // Mais no meio do caminho, onde a malha estica; a ponta fica onde a pessoa soltou.
      const w = share[i * 2] + share[i * 2 + 1]
      this.weightA[v] = 4 * w * Math.max(0, 1 - w)
    })
    for (let i = 0; i < 4; i++) this.#smooth(all, radius, 1, SLIDE)
    this.#release(all)
    for (const v of all) this.#touch(v)
    this.bvh.refit(nodes)
  }

  /** Desfaz dobras: alisa só os pontos onde dois triângulos vizinhos ficaram virados um contra o outro. */
  #unfold(vertices) {
    const { positions: p, index, faceStart, vertexFaces, mask } = this
    const normal = (f) => {
      const a = index[f * 3] * 3, b = index[f * 3 + 1] * 3, c = index[f * 3 + 2] * 3
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx
      const l = Math.hypot(x, y, z) || 1
      return [x / l, y / l, z / l]
    }
    const folded = (v) => {
      const around = []
      for (let f = faceStart[v]; f < faceStart[v + 1]; f++) around.push(normal(vertexFaces[f]))
      return around.some((a, i) => around.some((b, k) => k > i && a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < -0.1))
    }
    const ring = (list) => {
      const out = new Set(list)
      for (const v of list) for (let f = faceStart[v]; f < faceStart[v + 1]; f++) for (let k = 0; k < 3; k++) out.add(index[vertexFaces[f] * 3 + k])
      return [...out].filter((v) => this.strokeMark[v] === this.strokeId && !mask[v]) // só o que o traço já mexeu
    }
    let bad = vertices.filter(folded)
    if (!bad.length) return
    const touched = new Set()
    for (let pass = 0; pass < 12 && bad.length; pass++) {
      const area = ring(ring(bad))
      const next = area.map((v) => {
        let x = 0, y = 0, z = 0
        for (let f = faceStart[v]; f < faceStart[v + 1]; f++)
          for (let k = 0; k < 3; k++) {
            const w = index[vertexFaces[f] * 3 + k]
            if (w === v) continue
            x += p[w * 3]
            y += p[w * 3 + 1]
            z += p[w * 3 + 2]
          }
        const total = (faceStart[v + 1] - faceStart[v]) * 2
        return [x / total, y / total, z / total]
      })
      area.forEach((v, i) => {
        p.set(next[i], v * 3)
        touched.add(v)
      })
      bad = area.filter(folded)
    }
    for (const v of touched) this.#touch(v)
    this.bvh.refit(this.#nodesAround([...touched]))
  }

  /** Termina o traço. Devolve se algo mudou e se a malha esticou demais ali. */
  endStroke() {
    const s = this.stroke
    this.stroke = null
    if (!s || !s.vertices.length) return { changed: false, stretched: false }
    if (s.grab) this.#settle(s.grab)
    if (s.kind === 'move') this.#unfold(s.vertices)
    const layer = s.kind === 'move' ? this.activeLayer : null
    const entry = { kind: s.kind, vertices: Uint32Array.from(s.vertices), values: Float32Array.from(s.before), layer }
    if (layer) this.#store(layer, entry.vertices, entry.values)
    this.#remember(entry)
    return { changed: true, stretched: s.kind === 'move' && this.#stretched(s.vertices) }
  }

  /** Esticou se uma boa parte dos triângulos do traço ficou comprida demais. */
  #stretched(vertices) {
    const { index, faceStart, vertexFaces } = this
    const limit = this.grain * 2.6
    let long = 0, total = 0
    for (const v of vertices)
      for (let f = faceStart[v]; f < faceStart[v + 1]; f++) {
        const i = vertexFaces[f] * 3
        for (let k = 0; k < 3; k++) if (this.#edge(index[i + k], index[i + ((k + 1) % 3)]) > limit) long++
        total += 3
      }
    return long > total * 0.06
  }

  /**
   * Cria pontos novos onde o último traço esticou a malha. A forma, a máscara, a pintura e as
   * camadas continuam iguais, e tudo se desfaz junto com o traço. Devolve false se não deu.
   */
  refine() {
    const entry = this.undoStack.at(-1)
    if (this.stroke || entry?.kind !== 'move') return false
    this.flush() // as normais dão a curva dos pontos novos
    const { fur, activeLayer, index } = this
    const limit = this.grain * 2.2
    const positions = new Growing(this.positions), normals = new Growing(this.normals), mask = new Growing(this.mask)
    const layers = this.layers.map((l) => new Growing(l.data))
    const coat = fur && new Growing(fur)
    const length = (a, b) => {
      const p = positions.data
      return Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2])
    }

    const split = (a, b) => {
      const v = positions.length / 3
      const p = positions.data, n = normals.data
      const at = [0, 1, 2]
      const na = at.map((k) => n[a * 3 + k]), nb = at.map((k) => n[b * 3 + k])
      let wa = 0, wb = 0, same = 0
      for (const k of at) {
        const d = p[b * 3 + k] - p[a * 3 + k]
        wa += d * na[k]
        wb -= d * nb[k]
        same += na[k] * nb[k]
      }
      // Segue a curva da superfície; numa quina, fica no meio reto.
      const curved = same > 0.3 ? 1 / 8 : 0
      const bend = at.map((k) => -(wa * na[k] + wb * nb[k]) * curved)
      const size = Math.hypot(...at.map((k) => na[k] + nb[k])) || 1
      positions.push(...at.map((k) => (p[a * 3 + k] + p[b * 3 + k]) / 2 + bend[k]))
      normals.push(...at.map((k) => (na[k] + nb[k]) / size))
      layers.forEach((layer, i) => {
        const l = layer.data, k1 = i === this.active ? 1 / amount(activeLayer) : 0
        layer.push(...at.map((k) => (l[a * 3 + k] + l[b * 3 + k]) / 2 + bend[k] * k1))
      })
      mask.push((mask.data[a] + mask.data[b]) / 2)
      if (coat) for (let k = 0; k < FUR; k++) coat.push((coat.data[a * FUR + k] + coat.data[b * FUR + k]) / 2)
      return v
    }

    // Só os triângulos do traço entram na conta; os outros são copiados como estão.
    const near = new Uint8Array(this.count)
    for (const v of entry.vertices) near[v] = 1
    let hot = []
    const triangles = new Growing(new Uint32Array(0), index.length + 60000)
    for (let i = 0; i < index.length; i += 3) {
      const a = index[i], b = index[i + 1], c = index[i + 2]
      if (near[a] || near[b] || near[c]) hot.push(a, b, c)
      else {
        const { data, length: o } = triangles
        data[o] = a
        data[o + 1] = b
        data[o + 2] = c
        triangles.length += 3
      }
    }
    // Aresta da borda da região é dividida com um triângulo de fora: essa não pode ser cortada.
    const fixed = (v) => v < this.count && !near[v]
    for (let pass = 0; pass < 5 && positions.length / 3 < MAX_VERTICES; pass++) {
      const middles = new Map()
      const total = positions.length / 3
      const middle = (a, b) => {
        if (fixed(a) || fixed(b) || length(a, b) <= limit) return -1
        const key = a < b ? a * total + b : b * total + a
        let v = middles.get(key)
        // Sempre na mesma ordem, pra os dois triângulos da aresta concordarem.
        if (v === undefined) middles.set(key, (v = a < b ? split(a, b) : split(b, a)))
        return v
      }
      const next = []
      for (let i = 0; i < hot.length; i += 3) {
        let a = hot[i], b = hot[i + 1], c = hot[i + 2]
        let ab = middle(a, b), bc = middle(b, c), ca = middle(c, a)
        const cuts = (ab >= 0) + (bc >= 0) + (ca >= 0)
        if (!cuts) next.push(a, b, c)
        else if (cuts === 3) next.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca)
        else {
          // Gira até o caso conhecido: um corte em ab, ou dois em ab e bc.
          while (cuts === 1 ? ab < 0 : ca >= 0) [a, b, c, ab, bc, ca] = [b, c, a, bc, ca, ab]
          if (cuts === 1) next.push(a, ab, c, ab, b, c)
          else {
            next.push(ab, b, bc)
            if (length(a, bc) < length(ab, c)) next.push(a, ab, bc, a, bc, c)
            else next.push(a, ab, c, ab, bc, c)
          }
        }
      }
      if (!middles.size) break
      hot = next
    }
    if (positions.length === this.positions.length) return false
    for (let i = 0; i < hot.length; i += 3) triangles.push(hot[i], hot[i + 1], hot[i + 2])

    const before = this.data
    before.positions = this.positions.slice()
    before.layers = this.layers.slice()
    const { vertices, values, layer } = entry
    vertices.forEach((v, i) => { for (let k = 0; k < 3; k++) before.positions[v * 3 + k] = values[i * 3 + k] })
    if (layer) {
      // A camada também volta pro que era antes do traço.
      const data = layer.data.slice(), k = 1 / amount(layer)
      vertices.forEach((v, i) => { for (let c = 0; c < 3; c++) data[v * 3 + c] -= (this.positions[v * 3 + c] - values[i * 3 + c]) * k })
      before.layers = this.layers.map((l) => (l === layer ? { ...l, data } : l))
    }
    this.undoStack[this.undoStack.length - 1] = { kind: 'mesh', mesh: before }
    this.#loadMesh({
      ...before,
      positions: positions.done,
      index: triangles.done,
      mask: mask.done,
      fur: coat?.done ?? null,
      layers: this.layers.map((l, i) => ({ ...l, data: layers[i].done })),
    })
    this.#trimHistory()
    return true
  }

  /** Malhas inteiras ocupam memória: guarda só as mais novas. */
  #trimHistory() {
    let bytes = 0
    for (let i = this.undoStack.length - 1; i >= 0; i--) {
      const { mesh } = this.undoStack[i]
      if (mesh) bytes += [mesh.positions, mesh.index, mesh.mask, mesh.fur, ...mesh.layers.map((l) => l.data)].reduce((sum, list) => sum + (list?.byteLength ?? 0), 0)
      if (bytes > MAX_UNDO_BYTES && i < this.undoStack.length - 1) return void this.undoStack.splice(0, i + 1)
    }
  }

  /** Guarda na camada o quanto estes vértices andaram desde "before". */
  #store(layer, vertices, before) {
    const k = 1 / amount(layer)
    for (let i = 0; i < vertices.length; i++)
      for (let c = 0; c < 3; c++) {
        const o = vertices[i] * 3 + c
        layer.data[o] += (this.positions[o] - before[i * 3 + c]) * k
      }
  }

  /** Muda a máscara inteira: fn recebe o valor antigo e devolve o novo. */
  changeMask(fn) {
    if (this.stroke) return
    this.beginStroke()
    for (let v = 0; v < this.count; v++) {
      const value = fn(this.mask[v])
      if (value === this.mask[v]) continue
      this.#record('mask', v)
      this.mask[v] = value
      this.#touch(v)
    }
    return this.endStroke()
  }

  #remember(entry) {
    this.undoStack.push(entry)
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
    const entry = from.pop()
    if (entry.kind === 'mesh') {
      to.push({ kind: 'mesh', mesh: this.data })
      this.#loadMesh(entry.mesh)
      return true
    }
    if (entry.kind === 'layers' || entry.kind === 'bake') {
      to.push({ kind: entry.kind, ...this.layerState })
      if (entry.kind === 'layers') this.applyLayers(entry.layers, entry.active)
      else {
        this.layers = entry.layers
        this.active = entry.active
      }
      return true
    }
    const { kind, vertices, values, layer } = entry
    const target = this.#target(kind)
    const size = SIZES[kind]
    const other = new Float32Array(values.length)
    for (let i = 0; i < vertices.length; i++) {
      const o = vertices[i] * size
      for (let k = 0; k < size; k++) {
        other[i * size + k] = target[o + k]
        target[o + k] = values[i * size + k]
      }
      this.#touch(vertices[i])
    }
    if (layer) this.#store(layer, vertices, other)
    to.push({ kind, vertices, values: other, layer })
    if (kind === 'move') this.bvh.refit()
    if (kind === 'fur') this.furVersion++
    return true
  }
}
