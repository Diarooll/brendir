// Núcleo da escultura: malha, pincéis e desfazer. Não depende da tela.
import { BufferAttribute, BufferGeometry, DoubleSide, Matrix4, Ray, Sphere, Vector3 } from 'three'
import { INTERSECTED, MeshBVH, NOT_INTERSECTED } from 'three-mesh-bvh'

import { FUR } from './remesh.js'

const MAX_UNDO = 60
const MASK_SHADE = 0.62 // quanto a área protegida escurece

export const BRUSHES = ['pull', 'push', 'smooth', 'grab', 'inflate', 'clay', 'crease', 'flatten', 'mask', 'unmask', 'fur', 'shave', 'comb', 'paint', 'unpaint']
/** Pincéis que esticam a malha: depois de cada toque os pontos se espalham, pra ela não dobrar. */
const SPREADS = ['pull', 'inflate', 'clay', 'crease']
const SLIDE = 0.5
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
    return { positions: this.positions, index: this.index, mask: this.mask, fur: this.fur, head: this.head, ...this.layerState }
  }

  #setMesh({ positions, index, mask, fur }) {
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
   * Tudo o que está embaixo do círculo, seguindo a superfície a partir do centro.
   * Diferente de #gather, a base não fica pra trás quando a ponta já subiu.
   * hardness: 0 sobe em morro suave; 1 sobe quase reto, com o topo largo.
   */
  #column(start, center, axis, radius, hardness, weights, nodes) {
    const { index, positions: p, normals: n, mark, faceStart, vertexFaces } = this
    const id = ++this.markId
    const found = []
    const flat = hardness * 0.7, power = 3 - hardness
    let low = 0, high = 0
    const visit = (v) => {
      if (mark[v] === id) return
      mark[v] = id
      const o = v * 3
      const dx = p[o] - center.x, dy = p[o + 1] - center.y, dz = p[o + 2] - center.z
      const along = dx * axis.x + dy * axis.y + dz * axis.z
      const d = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - along * along)) / radius
      if (d >= 1) return
      const facing = Math.min(1, (n[o] * axis.x + n[o + 1] * axis.y + n[o + 2] * axis.z) * 2 + 1)
      if (facing <= 0) return // lado de trás
      const x = Math.max(0, d - flat) / (1 - flat)
      weights[v] = Math.pow(1 - x * x, power) * facing
      low = Math.min(low, along)
      high = Math.max(high, along)
      found.push(v)
    }
    visit(start)
    for (let i = 0; i < found.length; i++)
      for (let f = faceStart[found[i]]; f < faceStart[found[i] + 1]; f++)
        for (let k = 0; k < 3; k++) visit(index[vertexFaces[f] * 3 + k])

    const middle = new Vector3()
    this.bvh.shapecast({
      intersectsBounds: (box, isLeaf, score, depth, node) => {
        const half = box.min.distanceTo(box.max) / 2
        box.getCenter(middle).sub(center)
        const along = middle.dot(axis)
        const away = Math.sqrt(Math.max(0, middle.lengthSq() - along * along))
        if (away > radius + half || along < low - half || along > high + half) return NOT_INTERSECTED
        nodes.add(node)
        return INTERSECTED
      },
      intersectsRange: () => false,
    })
    return found
  }

  /** O vértice mais perto do centro do pincel. */
  #nearest(vertices, { x, y, z }) {
    const p = this.positions
    let best = -1, least = Infinity
    for (const v of vertices) {
      const d = (p[v * 3] - x) ** 2 + (p[v * 3 + 1] - y) ** 2 + (p[v * 3 + 2] - z) ** 2
      if (d < least) {
        least = d
        best = v
      }
    }
    return best
  }

  /**
   * Insistindo no mesmo lugar, mantém a direção de subida: se ela tremer a cada toque, a base do
   * bico enche de gominhos. Quando a caneta anda, a direção acompanha a superfície.
   */
  #steady(axis, center, radius, side) {
    const held = this.stroke.axes[side]
    if (!held) {
      this.stroke.axes[side] = { axis: axis.clone(), around: center.clone() }
      return
    }
    const away = center.clone().sub(held.around).projectOnPlane(held.axis).length() / radius
    axis.lerp(held.axis, 0.9 - 0.7 * Math.min(1, away)).normalize()
    held.axis.copy(axis)
    held.around.lerp(center, 0.15)
  }

  /**
   * Reúne os dois lados do pincel (o segundo só existe com simetria).
   * column: pega a coluna inteira embaixo do círculo, em vez de só o que está perto do centro.
   */
  #area({ center, normal, radius, symmetry, hardness = 0.5 }, wholeShape, column) {
    const nodes = new Set()
    const flip = (v) => new Vector3(-v.x, v.y, v.z)
    const make = (c, n, weights) => {
      let vertices = this.#gather(c, radius, weights, nodes, wholeShape ? null : n)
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
      if (column && vertices.length) {
        const start = this.#nearest(vertices, c)
        this.#steady(plane.normal, c, radius, weights === this.weightA ? 0 : 1)
        for (const v of vertices) weights[v] = 0
        vertices = this.#column(start, c, plane.normal, radius, hardness, weights, nodes)
      }
      return { vertices, plane }
    }
    const a = make(center, normal, this.weightA)
    const b = symmetry ? make(flip(center), flip(normal), this.weightB) : { vertices: [], plane: a.plane }
    const all = a.vertices.slice()
    for (const v of b.vertices) if (this.weightA[v] === 0) all.push(v)
    return { all, nodes, a: a.plane, b: b.plane }
  }

  #release(vertices) {
    for (const v of vertices) {
      this.weightA[v] = 0
      this.weightB[v] = 0
    }
  }

  beginStroke() {
    this.stroke = { kind: null, vertices: [], before: [], grab: null, axes: [] }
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
   * at: { center, normal, radius, symmetry, hardness (só no Puxar) }; strength: 0 a 1 (pode passar um pouco).
   */
  dab(brush, at, strength) {
    if (!this.stroke || strength <= 0) return
    if (COAT_BRUSHES.includes(brush)) this.#ensureFur()
    const area = this.#area(at, brush === 'smooth', brush === 'pull')
    const { all, nodes } = area
    if (!all.length) return
    if (brush === 'mask' || brush === 'unmask') this.#paintMask(all, brush === 'mask' ? strength : -strength)
    else if (COAT_BRUSHES.includes(brush)) this.#paintCoat(brush, all, strength, at)
    else {
      for (const v of all) this.#record('move', v)
      if (brush === 'smooth') this.#smooth(all, at.radius, Math.min(1, strength))
      else this.#displace(brush, area, at.radius, strength)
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

  #displace(brush, { all, a, b }, radius, strength) {
    const { positions: p, normals: n, weightA, weightB, mask } = this
    const step = radius * 0.12 * strength
    const soft = Math.min(1, strength * 0.5)
    const room = brush === 'push' ? Math.min(...[...new Set([a, b])].map((plane) => this.#room(plane, radius))) : 0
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
      pull: (o, w, plane) => along(plane, step * w),
      // Só rebaixa o que está acima de um plano logo abaixo da superfície (como no Nomad):
      // a ponta desce primeiro e o fundo fica parado, então a forma não vira do avesso.
      push: (o, w, plane) => {
        const extra = height(o, plane) + radius * 0.1
        if (extra > 0) along(plane, -Math.min(extra * Math.min(1, strength), radius * 0.07, room) * w)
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

  /** Termina o traço. Devolve se algo mudou e se a malha esticou demais ali. */
  endStroke() {
    const s = this.stroke
    this.stroke = null
    if (!s || !s.vertices.length) return { changed: false, stretched: false }
    if (s.grab) this.#settle(s.grab)
    const layer = s.kind === 'move' ? this.activeLayer : null
    const entry = { kind: s.kind, vertices: Uint32Array.from(s.vertices), values: Float32Array.from(s.before), layer }
    if (layer) this.#store(layer, entry.vertices, entry.values)
    this.#remember(entry)
    return { changed: true, stretched: s.kind === 'move' && this.#stretched(s.vertices) }
  }

  /** Esticou se uma boa parte dos triângulos do traço ficou comprida demais. */
  #stretched(vertices) {
    const { index, faceStart, vertexFaces } = this
    const limit = this.averageEdge * 2.6
    let long = 0, total = 0
    for (const v of vertices)
      for (let f = faceStart[v]; f < faceStart[v + 1]; f++) {
        const i = vertexFaces[f] * 3
        for (let k = 0; k < 3; k++) if (this.#edge(index[i + k], index[i + ((k + 1) % 3)]) > limit) long++
        total += 3
      }
    return long > total * 0.06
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
