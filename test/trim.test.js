import assert from 'node:assert/strict'
import test from 'node:test'
import { Matrix4, PerspectiveCamera, Vector3 } from 'three'
import { buildSphere } from '../src/sculpt.js'
import { bounds, inspect } from '../src/shapes.js'
import { trim } from '../src/trim.js'

const W = 800, H = 800
const camera = new PerspectiveCamera(35, 1, 0.02, 80)
camera.position.z = 5
camera.updateMatrixWorld()
const view = {
  matrix: new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).toArray(),
  width: W,
  height: H,
  pixel: (2 * Math.tan((35 * Math.PI) / 360)) / H,
}
const ball = (detail = 5) => {
  const s = buildSphere(detail)
  const count = s.positions.length / 3
  return { ...s, mask: new Float32Array(count), fur: new Float32Array(count * 8).fill(1) }
}
const box = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]

test('corta a metade direita e fecha a face', () => {
  const out = trim(ball(), box(400, 0, 800, 800), view, false)
  assert.deepEqual(inspect(out), { closed: true, parts: 1 })
  const { min, max } = bounds([out])
  assert.ok(Math.abs(max[0]) < 0.03, `sobrou até ${max[0]}`)
  assert.ok(Math.abs(min[0] + 1) < 0.02)
  // Na face do corte não há pelo; no resto, continua.
  let face = 0, furry = 0
  for (let v = 0; v < out.mask.length; v++) {
    const p = out.positions.slice(v * 3, v * 3 + 3)
    if (Math.hypot(...p) < 0.8) { face++; assert.equal(out.fur[v * 8], 0) }
    else if (out.fur[v * 8] > 0.9) furry++
  }
  assert.ok(face > 100 && furry > 1000)
})

test('com simetria corta dos dois lados', () => {
  const { min, max } = bounds([trim(ball(), box(540, 0, 800, 800), view, true)])
  assert.ok(max[0] < 0.75 && Math.abs(max[0] + min[0]) < 0.03)
})

test('laço no meio abre um túnel fechado', () => {
  const circle = Array.from({ length: 40 }, (_, i) => [400 + 60 * Math.cos(i * 0.157), 400 + 60 * Math.sin(i * 0.157)])
  const out = trim(ball(), circle, view, false)
  assert.deepEqual(inspect(out), { closed: true, parts: 1 })
  for (let i = 0; i < out.positions.length; i += 3) assert.ok(Math.hypot(out.positions[i], out.positions[i + 1]) > 0.17)
})

test('fora não corta, e tudo dentro some', () => {
  assert.equal(trim(ball(3), box(0, 0, 40, 40), view, false), undefined)
  assert.equal(trim(ball(3), box(0, 0, 800, 800), view, false), null)
})

test('contorno tremido dá um corte liso, sem dobras na borda', () => {
  let seed = 7
  const shake = () => ((seed = (seed * 48271) % 2147483647) / 2147483647 - 0.5) * 4
  const wobbly = Array.from({ length: 90 }, (_, i) => [560 + 90 * Math.cos(i * 0.07) + shake(), 400 + 150 * Math.sin(i * 0.07) + shake()])
  const out = trim(ball(6), wobbly, view, true)
  assert.deepEqual(inspect(out), { closed: true, parts: 1 })
  const { positions: p, index } = out
  const at = (v) => new Vector3().fromArray(p, v * 3)
  const seen = new Map(), angles = []
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => at(index[t + k]))
    const cutFace = [a, b, c].every((v) => v.length() < 0.95)
    const normal = b.sub(a).cross(c.sub(a)).normalize()
    for (let k = 0; k < 3; k++) {
      const v = index[t + k], w = index[t + ((k + 1) % 3)]
      const key = Math.min(v, w) + '-' + Math.max(v, w)
      const other = seen.get(key)
      if (!other) seen.set(key, { normal, cutFace })
      else if (cutFace && other.cutFace) angles.push((Math.acos(Math.min(1, normal.dot(other.normal))) * 180) / Math.PI)
    }
  }
  angles.sort((a, b) => a - b)
  assert.ok(angles.length > 1000)
  assert.ok(angles[Math.floor(angles.length * 0.95)] < 4.5, `95% até ${angles[Math.floor(angles.length * 0.95)]} graus`)
  assert.ok(angles.at(-1) < 12, `maior dobra: ${angles.at(-1)} graus`)
})
