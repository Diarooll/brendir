// Câmera livre: gira pra qualquer lado, sem travar em cima nem embaixo.
import { MathUtils, PerspectiveCamera, Quaternion, Vector3 } from 'three'

const MIN = 0.6, MAX = 16

export class FreeCamera {
  constructor(element) {
    this.element = element
    this.camera = new PerspectiveCamera(35, 1, 0.02, 80)
    this.target = new Vector3()
    this.reset()
  }

  /** Olha pro centro, de uma distância que cabe um modelo desse raio. */
  reset(center = new Vector3(), radius = 1) {
    this.target.copy(center)
    this.camera.up.set(0, 1, 0)
    this.camera.position.set(1.1, 1.0, 5).setLength(MathUtils.clamp(radius * 5.2, 1.5, MAX)).add(center)
    this.camera.lookAt(this.target)
    this.camera.updateMatrixWorld()
  }

  get distance() {
    return this.camera.position.distanceTo(this.target)
  }

  #axis(column) {
    return new Vector3().setFromMatrixColumn(this.camera.matrixWorld, column)
  }

  /** Tamanho de um pixel da tela, medido na profundidade dada. */
  pixelSize(depth) {
    return (2 * depth * Math.tan(MathUtils.degToRad(this.camera.fov / 2))) / this.element.clientHeight
  }

  rotate(dx, dy) {
    const turn = new Quaternion()
      .setFromAxisAngle(this.#axis(1), -dx * 0.006)
      .multiply(new Quaternion().setFromAxisAngle(this.#axis(0), -dy * 0.006))
    this.camera.position.sub(this.target).applyQuaternion(turn).add(this.target)
    this.camera.quaternion.premultiply(turn).normalize()
    this.camera.updateMatrixWorld()
  }

  pan(dx, dy) {
    const size = this.pixelSize(this.distance)
    const move = this.#axis(0).multiplyScalar(-dx * size).add(this.#axis(1).multiplyScalar(dy * size))
    this.camera.position.add(move)
    this.target.add(move)
    this.camera.updateMatrixWorld()
  }

  /** factor < 1 aproxima. Com x e y, aproxima em direção ao cursor. */
  zoom(factor, x, y) {
    const before = this.distance
    const after = MathUtils.clamp(before * factor, MIN, MAX)
    if (x !== undefined) {
      const r = this.element.getBoundingClientRect()
      const k = 1 - after / before
      this.pan(-(x - r.left - r.width / 2) * k, -(y - r.top - r.height / 2) * k)
    }
    this.camera.position.sub(this.target).setLength(after).add(this.target)
    this.camera.updateMatrixWorld()
  }

  resize() {
    this.camera.aspect = this.element.clientWidth / this.element.clientHeight
    this.camera.updateProjectionMatrix()
  }
}
