// Câmera com movimento suave e quatro modos:
// orbit: gira em volta do modelo com o horizonte reto; flat: igual, mas sem perspectiva;
// free: gira pra qualquer lado, podendo inclinar; fly: olha em volta e anda, como num jogo.
import { MathUtils, Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three'

const MIN = 0.6, MAX = 16
const UP = new Vector3(0, 1, 0)
const FOV = 35, FLAT_FOV = 1.5
const half = (fov) => Math.tan(MathUtils.degToRad(fov / 2))
const DEFAULT_SIDE = new Vector3(1.1, 1, 5)

export class FreeCamera {
  constructor(element) {
    this.element = element
    this.camera = new PerspectiveCamera(FOV, 1, 0.02, 80)
    // "goal" é onde a câmera quer chegar; "now" vai atrás dela a cada quadro.
    this.goal = { target: new Vector3(), turn: new Quaternion(), distance: 5 }
    this.now = { target: new Vector3(), turn: new Quaternion(), distance: 5 }
    this.mode = 'orbit'
    this.pivot = null
    this.direction = 1
    this.reset()
    this.update(Infinity)
  }

  setMode(mode) {
    this.mode = mode
    const { camera, goal } = this
    camera.fov = mode === 'flat' ? FLAT_FOV : FOV
    camera.updateProjectionMatrix()
    // Saindo do modo Livre, endireita o horizonte.
    if (mode !== 'free') {
      const back = new Vector3(0, 0, 1).applyQuaternion(goal.turn)
      if (Math.abs(back.y) < 0.999) goal.turn.setFromRotationMatrix(new Matrix4().lookAt(back, new Vector3(), UP))
    }
  }

  /** Olha pro centro a partir de um lado, de uma distância que cabe um modelo desse raio. */
  reset(center = new Vector3(), radius = 1, side = DEFAULT_SIDE) {
    // Visto de cima ou de baixo, o "pra cima" da tela precisa ser outro.
    const up = side.x || side.z ? UP : new Vector3(0, 0, -Math.sign(side.y))
    this.goal.target.copy(center)
    this.goal.turn.setFromRotationMatrix(new Matrix4().lookAt(side, new Vector3(), up))
    this.goal.distance = MathUtils.clamp(radius * 5.2, 1.5, MAX)
  }

  update(seconds) {
    const { goal, now, camera } = this
    const k = 1 - Math.exp(-seconds * 20)
    now.target.lerp(goal.target, k)
    now.turn.slerp(goal.turn, k)
    now.distance += (goal.distance - now.distance) * k
    camera.quaternion.copy(now.turn)
    // Sem perspectiva: olha de muito longe com uma lente bem fechada, no mesmo enquadramento.
    const distance = (now.distance * half(FOV)) / half(camera.fov)
    const near = Math.max(0.02, distance - 40)
    if (camera.near !== near) {
      camera.near = near
      camera.far = distance + 80
      camera.updateProjectionMatrix()
    }
    camera.position.set(0, 0, distance).applyQuaternion(now.turn).add(now.target)
    camera.updateMatrixWorld()
  }

  /** Tamanho de um pixel da tela, medido na profundidade dada. */
  pixelSize(depth) {
    return (2 * depth * half(this.camera.fov)) / this.element.clientHeight
  }

  /** Começo de um giro. pivot: ponto do modelo que fica parado (ou o centro da vista). */
  hold(pivot = null) {
    const { goal } = this
    this.pivot = pivot?.clone() ?? null
    // Voando, quem gira é a cabeça: a câmera fica no lugar.
    if (this.mode === 'fly') this.pivot = new Vector3(0, 0, goal.distance).applyQuaternion(goal.turn).add(goal.target)
    // De cabeça pra baixo, arrastar pro lado precisa inverter pra continuar natural.
    this.direction = this.mode !== 'free' && UP.clone().applyQuaternion(goal.turn).y < -0.01 ? -1 : 1
  }

  rotate(dx, dy) {
    const { goal } = this
    const side = new Vector3(1, 0, 0).applyQuaternion(goal.turn)
    const yaw = this.mode === 'free' ? UP.clone().applyQuaternion(goal.turn) : UP
    const speed = this.mode === 'fly' ? 0.003 : 0.006
    const turn = new Quaternion()
      .setFromAxisAngle(yaw, -dx * speed * this.direction)
      .multiply(new Quaternion().setFromAxisAngle(side, -dy * speed))
    if (this.pivot) goal.target.sub(this.pivot).applyQuaternion(turn).add(this.pivot)
    goal.turn.premultiply(turn).normalize()
  }

  pan(dx, dy) {
    const { goal } = this
    const size = (2 * goal.distance * half(FOV)) / this.element.clientHeight
    goal.target.add(new Vector3(-dx * size, dy * size, 0).applyQuaternion(goal.turn))
    goal.target.clampLength(0, 30) // não deixa se perder do modelo
  }

  /** factor < 1 aproxima. Com x e y, aproxima em direção ao cursor. */
  zoom(factor, x, y) {
    const { goal } = this
    if (this.mode === 'fly') return this.#advance(Math.log(1 / factor) * 2)
    const before = goal.distance
    const after = MathUtils.clamp(before * factor, MIN, MAX)
    if (x !== undefined) {
      const r = this.element.getBoundingClientRect()
      const k = 1 - after / before
      this.pan(-(x - r.left - r.width / 2) * k, -(y - r.top - r.height / 2) * k)
    }
    goal.distance = after
  }

  /** Anda pra frente na direção do olhar, podendo passar do modelo. */
  #advance(amount) {
    this.goal.target.add(new Vector3(0, 0, -amount).applyQuaternion(this.goal.turn)).clampLength(0, 30)
  }

  /** Teclado: right, up e forward vão de -1 a 1. */
  walk(right, up, forward, seconds) {
    const pixels = this.element.clientHeight * 0.7 * seconds
    if (right || up) this.pan(-right * pixels, up * pixels)
    if (forward) this.zoom(Math.exp(-forward * 1.3 * seconds))
  }

  resize() {
    this.camera.aspect = this.element.clientWidth / this.element.clientHeight
    this.camera.updateProjectionMatrix()
  }
}
