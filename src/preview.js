// Exemplo ao vivo do pincel: uma bolinha esculpida de verdade, com o mesmo tamanho e força.
import * as THREE from 'three'
import { FUR_DEFAULTS, FurVisual, showPaint } from './fur.js'
import { buildSphere, SculptMesh } from './sculpt.js'

const STEPS = 16
const FLAT_START = { smooth: true, flatten: true }

export class BrushPreview {
  constructor(canvas) {
    this.canvas = canvas
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    this.renderer.setSize(canvas.width, canvas.height, false)
    this.scene = new THREE.Scene()
    this.camera = new THREE.PerspectiveCamera(30, canvas.width / canvas.height, 0.1, 20)
    this.camera.position.set(0.9, 1.1, 4.2)
    this.camera.lookAt(0, 0, 0)
    const key = new THREE.DirectionalLight('#fff1e2', 2.4)
    key.position.set(-3, 3.5, 2)
    const fill = new THREE.DirectionalLight('#b9c4dc', 0.9)
    fill.position.set(4, -0.5, 2.5)
    this.scene.add(key, fill, new THREE.HemisphereLight('#d9dce6', '#6a625e', 0.8))

    const ball = buildSphere(5)
    this.plain = ball.positions.slice()
    // Pra mostrar Alisar e Achatar, a bolinha começa cheia de ondas.
    this.bumpy = ball.positions.slice()
    for (let i = 0; i < this.bumpy.length; i += 3) {
      const k = 1 + 0.045 * Math.sin(this.plain[i] * 13) * Math.cos(this.plain[i + 1] * 13)
      for (let c = 0; c < 3; c++) this.bumpy[i + c] *= k
    }
    this.sculpt = new SculptMesh(ball)
    const material = new THREE.MeshStandardMaterial({ color: '#d9a888', roughness: 0.6, vertexColors: true })
    showPaint(material)
    this.fur = new FurVisual(this.sculpt, { ...FUR_DEFAULTS, volume: 10 })
    this.scene.add(new THREE.Mesh(this.sculpt.geometry, material), this.fur.object)
    this.ray = new THREE.Ray()
    this.step = 0
    this.settings = null
  }

  /** settings: { brush, radius, strength, symmetry }. animate: mostra o traço acontecendo. */
  start(settings, animate) {
    this.settings = settings
    this.#begin()
    if (!animate) while (this.step < STEPS) this.#advance()
    this.animate = animate
    this.wait = 0
    this.#draw()
  }

  stop() {
    this.settings = null
  }

  /** Chamar a cada quadro. */
  tick() {
    if (!this.settings || !this.animate) return
    if (this.step < STEPS) {
      if (++this.wait % 3 === 0) this.#advance()
    } else if (++this.wait > STEPS * 3 + 50) {
      this.wait = 0
      this.#begin()
    }
    this.#draw()
  }

  #draw() {
    this.sculpt.flush()
    this.fur.update(1, '#d9a888')
    this.renderer.render(this.scene, this.camera)
  }

  #at(x, y) {
    this.ray.origin.set(x, y, 5)
    this.ray.direction.set(0, 0, -1)
    const hit = this.sculpt.bvh.raycastFirst(this.ray, THREE.FrontSide)
    return hit && { center: hit.point, normal: hit.face.normal, radius: this.settings.radius, hardness: this.settings.hardness, symmetry: false, color: this.settings.color }
  }

  #begin() {
    const { brush } = this.settings
    this.sculpt.reset(FLAT_START[brush] ? this.bumpy : this.plain)
    this.step = 0
    // Pra tirar, pentear ou apagar, a bolinha já começa com pelo ou tinta.
    if (['shave', 'comb', 'unpaint'].includes(brush))
      this.sculpt.changeFur((fur, o) => fur.set([brush === 'unpaint' ? 0 : 0.8, 0, -1, 0, ...this.settings.color, 1], o))
    this.last = null
    this.sculpt.beginStroke()
    if (brush === 'grab') this.sculpt.beginGrab(this.#at(0.25, 0.35))
  }

  #advance() {
    const { brush, strength } = this.settings
    const t = ++this.step / STEPS
    if (brush === 'grab') this.sculpt.moveGrab(new THREE.Vector3(0.45 * t, 0.55 * t, 0.2 * t))
    else {
      const at = this.#at(-0.5 + t, 0.18 * Math.sin(t * Math.PI))
      if (at && this.last) at.move = at.center.clone().sub(this.last).normalize()
      if (at) this.last = at.center
      if (at) this.sculpt.dab(brush, at, strength)
    }
    this.sculpt.flush()
  }
}
