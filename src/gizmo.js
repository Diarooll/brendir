// Posicionador: setas movem, círculos giram, cubos esticam. Tudo junto, sem trocar de modo.
import * as THREE from 'three'

const SIZE = 84 // raio dos círculos na tela, em pixels
const REACH = 13 // a que distância (px) um toque ainda pega a alça
const AXES = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)]
const COLORS = ['#dd6350', '#62a350', '#4f83d6']
const ACCENT = '#e8965f', RIM = '#6d7078'
const TURNING = '#ff1f8f' // giro em uso: aparece em massinha de qualquer cor
const ARROW = 1.36, CUBE = 1.72, RIM_RADIUS = 1.16, CORNER = 1.24

const paint = (color, flat, opacity = 1) =>
  new (flat ? THREE.MeshBasicMaterial : THREE.MeshLambertMaterial)({ color, ...(flat ? {} : { emissive: color, emissiveIntensity: 0.55 }), depthTest: false, depthWrite: false, transparent: true, opacity, side: flat ? THREE.DoubleSide : THREE.FrontSide })

export class Gizmo {
  constructor(view, label) {
    this.view = view
    this.label = label
    this.object = new THREE.Group()
    this.object.visible = false
    this.center = new THREE.Vector3()
    this.drag = null
    this.hovered = null
    this.handles = new Map() // nome -> { mesh, color, kind, axis, line, width }
    const add = (name, kind, axis, color, ...meshes) => {
      const group = new THREE.Group()
      group.add(...meshes)
      meshes.forEach((m) => (m.renderOrder = kind === 'turn' ? 3 : 4))
      this.object.add(group)
      this.handles.set(name, { name, group, kind, axis, color, line: [], width: 0 })
      return group
    }
    const up = new THREE.Vector3(0, 1, 0)
    AXES.forEach((axis, i) => {
      const color = COLORS[i]
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, ARROW - 0.1, 10).translate(0, (ARROW - 0.1) / 2, 0), paint(color, true))
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.085, 0.27, 24).translate(0, ARROW, 0), paint(color))
      add(`move${i}`, 'move', axis, color, shaft, tip).quaternion.setFromUnitVectors(up, axis)
      const cube = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.15, 0.15).translate(...axis.clone().multiplyScalar(CUBE).toArray()), paint(color))
      add(`size${i}`, 'size', axis, color, cube)
      add(`turn${i}`, 'turn', axis, color, new THREE.Mesh(new THREE.TorusGeometry(1, 0.024, 8, 64, Math.PI), paint(color, true)))
    })
    add('turnView', 'turn', null, RIM, new THREE.Mesh(new THREE.TorusGeometry(RIM_RADIUS, 0.014, 8, 96), paint(RIM, true)))
    add('moveView', 'move', null, ACCENT, new THREE.Mesh(new THREE.SphereGeometry(0.095, 24, 16), paint(ACCENT)))
    add('sizeAll', 'size', null, ACCENT, new THREE.Mesh(new THREE.SphereGeometry(0.095, 24, 16).translate(CORNER, CORNER, 0), paint(ACCENT)))
    // Fatia que mostra o quanto já girou.
    this.slice = new THREE.Mesh(new THREE.BufferGeometry(), paint(TURNING, true, 0.5))
    this.slice.renderOrder = 2
    this.slice.visible = false
    this.object.add(this.slice)
  }

  get dragging() {
    return !!this.drag
  }

  show(center) {
    this.object.visible = true
    this.center.copy(center)
    this.update()
  }

  hide() {
    this.object.visible = false
    this.drag = null
    this.#say('')
  }

  #say(text, x, y) {
    this.label.hidden = !text
    this.label.textContent = text
    if (text) this.label.style.translate = `${x + 18}px ${y - 34}px`
  }

  #toScreen(point) {
    const r = this.view.element.getBoundingClientRect()
    const p = point.clone().project(this.view.camera)
    return [r.left + ((p.x + 1) / 2) * r.width, r.top + ((1 - p.y) / 2) * r.height]
  }

  #ray(x, y) {
    const r = this.view.element.getBoundingClientRect()
    const caster = new THREE.Raycaster()
    caster.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, 1 - ((y - r.top) / r.height) * 2), this.view.camera)
    return caster.ray
  }

  /** Chamar a cada quadro: mantém o tamanho na tela e vira os círculos pra câmera. */
  update() {
    if (!this.object.visible) return
    const { camera } = this.view
    const position = this.drag ? this.center.clone().add(this.drag.moved) : this.center
    const depth = -position.clone().applyMatrix4(camera.matrixWorldInverse).z
    const scale = (this.scale = this.view.pixelSize(Math.max(depth, 0.05)) * SIZE)
    this.object.position.copy(position)
    this.object.scale.setScalar(scale)
    const toCamera = (this.toCamera = camera.position.clone().sub(position).normalize())
    const at = (v) => this.#toScreen(v.clone().multiplyScalar(scale).add(position))
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion), top = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion)

    for (const h of this.handles.values()) {
      const { group, axis, kind, name } = h
      const facing = axis ? Math.abs(axis.dot(toCamera)) : 0
      h.usable = true
      if (!axis) {
        group.quaternion.copy(camera.quaternion)
        if (kind === 'turn') h.line = Array.from({ length: 49 }, (_, i) => at(right.clone().multiplyScalar(Math.cos((i / 24) * Math.PI) * RIM_RADIUS).addScaledVector(top, Math.sin((i / 24) * Math.PI) * RIM_RADIUS)))
        else h.line = [at(name === 'sizeAll' ? right.clone().add(top).multiplyScalar(CORNER) : new THREE.Vector3())]
      } else if (kind === 'turn') {
        h.usable = facing < 0.97 // de frente, o círculo de fora já faz esse giro
        const y = toCamera.clone().addScaledVector(axis, -axis.dot(toCamera)).normalize()
        const x = y.clone().cross(axis)
        group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, axis))
        h.line = Array.from({ length: 25 }, (_, i) => at(x.clone().multiplyScalar(Math.cos((i / 24) * Math.PI)).addScaledVector(y, Math.sin((i / 24) * Math.PI))))
      } else {
        h.usable = facing < 0.98 // apontando pra câmera não dá pra arrastar
        h.line = kind === 'move' ? [at(axis.clone().multiplyScalar(0.3)), at(axis.clone().multiplyScalar(ARROW + 0.12))] : [at(axis.clone().multiplyScalar(CUBE))]
      }
      const active = this.drag ? this.drag.handle === h : this.hovered === h
      group.visible = h.usable && (!this.drag || active)
      for (const { material } of group.children) {
        material.color.set(!active ? h.color : kind === 'turn' ? TURNING : '#ffc9a3')
        material.emissive?.copy(material.color)
      }
    }
  }

  /** Alça mais perto do ponto da tela, se alguma estiver ao alcance. */
  #find(x, y) {
    let best = null, bestDistance = Infinity
    for (const h of this.handles.values()) {
      if (!h.usable) continue
      const single = h.line.length === 1
      let d = single ? Math.hypot(h.line[0][0] - x, h.line[0][1] - y) - 5 : Infinity
      for (let i = 1; i < h.line.length; i++) {
        const [ax, ay] = h.line[i - 1], [bx, by] = h.line[i]
        const dx = bx - ax, dy = by - ay
        const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)))
        d = Math.min(d, Math.hypot(ax + dx * t - x, ay + dy * t - y))
      }
      if (d < REACH && d < bestDistance) [best, bestDistance] = [h, d]
    }
    return best
  }

  hover(x, y) {
    this.hovered = this.object.visible && !this.drag ? this.#find(x, y) : null
    return !!this.hovered
  }

  /** Quanto o ponteiro anda ao longo de um eixo que passa pelo centro. */
  #along(axis, x, y) {
    const ray = this.#ray(x, y)
    const w = ray.origin.clone().sub(this.center)
    const b = ray.direction.dot(axis)
    return (w.dot(axis) - b * w.dot(ray.direction)) / Math.max(1e-4, 1 - b * b)
  }

  #onPlane(normal, x, y) {
    return this.#ray(x, y).intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(normal, this.center), new THREE.Vector3())
  }

  /** Começa a arrastar, se houver uma alça ali. */
  begin(x, y) {
    if (!this.object.visible) return false
    this.update()
    const handle = this.#find(x, y)
    if (!handle) return false
    const d = (this.drag = { handle, x, y, moved: new THREE.Vector3(), turn: 0 })
    // O círculo de fora fica paralelo à tela; o giro e a fatia usam esse mesmo plano.
    const axis = handle.axis ?? (handle.kind === 'turn' ? new THREE.Vector3(0, 0, 1).applyQuaternion(this.view.camera.quaternion) : this.toCamera.clone())
    d.axis = axis
    if (handle.kind === 'turn') {
      const facing = Math.abs(axis.dot(this.toCamera))
      const from = facing > 0.25 && this.#onPlane(axis, x, y)
      if (from) d.from = from.sub(this.center).normalize()
      else {
        // Círculo visto de lado: conta o quanto a caneta anda ao longo dele.
        d.from = this.toCamera.clone().addScaledVector(axis, -axis.dot(this.toCamera)).normalize()
        const [ax, ay] = this.#toScreen(this.center.clone().addScaledVector(d.from, this.scale))
        const [bx, by] = this.#toScreen(this.center.clone().addScaledVector(d.from, this.scale).addScaledVector(axis.clone().cross(d.from), this.scale * 0.1))
        const l = Math.hypot(bx - ax, by - ay) || 1
        d.tangent = [(bx - ax) / l, (by - ay) / l]
      }
      d.last = 0
    } else if (handle.axis) d.start = this.#along(axis, x, y)
    else if (handle.kind === 'move') d.start = this.#onPlane(axis, x, y)
    else {
      const [cx, cy] = this.#toScreen(this.center)
      d.middle = [cx, cy]
      d.start = Math.hypot(x - cx, y - cy)
    }
    return true
  }

  /** Continua arrastando. Devolve a transformação desde o começo. */
  move(x, y) {
    const d = this.drag
    const { kind, axis: fixed } = d.handle
    const turn = new THREE.Quaternion(), size = new THREE.Vector3(1, 1, 1)
    if (kind === 'move') {
      if (fixed) d.moved.copy(d.axis).multiplyScalar(this.#along(d.axis, x, y) - d.start)
      else {
        const now = this.#onPlane(d.axis, x, y)
        if (now) d.moved.copy(now).sub(d.start)
      }
      d.moved.clampLength(0, 30)
    } else if (kind === 'size') {
      const now = fixed ? this.#along(d.axis, x, y) : Math.hypot(x - d.middle[0], y - d.middle[1])
      const k = THREE.MathUtils.clamp(now / d.start, 0.08, 12) // não some nem vira do avesso
      if (fixed) size.set(...fixed.toArray().map((n) => (n ? k : 1)))
      else size.setScalar(k)
      this.#say(`${Math.round(k * 100)}%`, x, y)
    } else {
      let angle = d.last
      if (d.tangent) angle = ((x - d.x) * d.tangent[0] + (y - d.y) * d.tangent[1]) / SIZE
      else {
        const now = this.#onPlane(d.axis, x, y)
        if (now) {
          now.sub(this.center)
          angle = Math.atan2(now.dot(d.axis.clone().cross(d.from)), now.dot(d.from))
          angle += Math.round((d.last - angle) / (Math.PI * 2)) * Math.PI * 2 // continua contando depois de meia volta
        }
      }
      d.last = angle
      turn.setFromAxisAngle(d.axis, angle)
      this.#showSlice(d, angle)
      this.#say(`${Math.round(THREE.MathUtils.radToDeg(angle))}°`, ...this.#beside(x, y))
    }
    const c = this.center
    return new THREE.Matrix4()
      .compose(c.clone().add(d.moved), turn, size)
      .multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z))
  }

  /** Ponto fora do círculo, na direção da caneta, pra etiqueta não cobrir a fatia. */
  #beside(x, y) {
    const [cx, cy] = this.#toScreen(this.center)
    const l = Math.hypot(x - cx, y - cy) || 1
    const far = Math.max(l, SIZE * RIM_RADIUS) + 34
    // #say desloca a etiqueta: desconta isso e centraliza no ponto.
    return [cx + ((x - cx) / l) * far - 18 - this.label.offsetWidth / 2, cy + ((y - cy) / l) * far + 34 - this.label.offsetHeight / 2]
  }

  #showSlice({ axis, from, handle }, angle) {
    const radius = handle.axis ? 1 : RIM_RADIUS
    this.slice.geometry.dispose()
    this.slice.geometry = new THREE.CircleGeometry(radius, 64, 0, THREE.MathUtils.clamp(angle, -Math.PI * 2, Math.PI * 2))
    this.slice.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(from, axis.clone().cross(from), axis))
    this.slice.visible = true
  }

  end() {
    this.drag = null
    this.slice.visible = false
    this.#say('')
  }
}
