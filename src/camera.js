// Câmera: gira em volta do ponto tocado, sem travar nem entortar o horizonte, com movimento suave.
import { MathUtils, Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three'

const MIN = 0.6, MAX = 16
const UP = new Vector3(0, 1, 0)
const DEFAULT_SIDE = new Vector3(1.1, 1, 5)

export class FreeCamera {
  constructor(element) {
    this.element = element
    this.camera = new PerspectiveCamera(35, 1, 0.02, 80)
    // "goal" é onde a câmera quer chegar; "now" vai atrás dela a cada quadro.
    this.goal = { target: new Vector3(), turn: new Quaternion(), distance: 5 }
    this.now = { target: new Vector3(), turn: new Quaternion(), distance: 5 }
    this.pivot = null
    this.direction = 1
    this.reset()
    this.update(Infinity)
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
    camera.position.set(0, 0, now.distance).applyQuaternion(now.turn).add(now.target)
    camera.updateMatrixWorld()
  }

  /** Tamanho de um pixel da tela, medido na profundidade dada. */
  pixelSize(depth) {
    return (2 * depth * Math.tan(MathUtils.degToRad(this.camera.fov / 2))) / this.element.clientHeight
  }

  /** Começo de um giro. pivot: ponto do modelo que fica parado (ou o centro da vista). */
  hold(pivot = null) {
    this.pivot = pivot?.clone() ?? null
    // De cabeça pra baixo, arrastar pro lado precisa inverter pra continuar natural.
    this.direction = UP.clone().applyQuaternion(this.goal.turn).y < -0.01 ? -1 : 1
  }

  rotate(dx, dy) {
    const { goal } = this
    const side = new Vector3(1, 0, 0).applyQuaternion(goal.turn)
    const turn = new Quaternion()
      .setFromAxisAngle(UP, -dx * 0.006 * this.direction)
      .multiply(new Quaternion().setFromAxisAngle(side, -dy * 0.006))
    if (this.pivot) goal.target.sub(this.pivot).applyQuaternion(turn).add(this.pivot)
    goal.turn.premultiply(turn).normalize()
  }

  pan(dx, dy) {
    const { goal } = this
    const size = this.pixelSize(goal.distance)
    goal.target.add(new Vector3(-dx * size, dy * size, 0).applyQuaternion(goal.turn))
  }

  /** factor < 1 aproxima. Com x e y, aproxima em direção ao cursor. */
  zoom(factor, x, y) {
    const { goal } = this
    const before = goal.distance
    const after = MathUtils.clamp(before * factor, MIN, MAX)
    if (x !== undefined) {
      const r = this.element.getBoundingClientRect()
      const k = 1 - after / before
      this.pan(-(x - r.left - r.width / 2) * k, -(y - r.top - r.height / 2) * k)
    }
    goal.distance = after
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
