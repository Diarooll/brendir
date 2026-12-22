import assert from 'node:assert/strict'
import test from 'node:test'
import { Ray, Vector3 } from 'three'
import { buildSphere, SculptMesh } from '../src/sculpt.js'

const make = () => new SculptMesh(buildSphere(5))
const SIDE = new Vector3(0.6, 0, 0.8)
const reach = (m, dir) => {
  let best = -Infinity
  for (let i = 0; i < m.count; i++) best = Math.max(best, new Vector3().fromArray(m.positions, i * 3).dot(dir))
  return best
}
const paint = (m, brush, at, strength, symmetry = false, times = 5) => {
  m.beginStroke()
  for (let i = 0; i < times; i++) m.dab(brush, at, 0.4, strength, symmetry)
  m.endStroke()
  m.flush()
}

test('a esfera é fechada: toda aresta pertence a dois triângulos', () => {
  const { index, positions } = buildSphere(4)
  const edges = new Map()
  for (let i = 0; i < index.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const a = index[i + k], b = index[i + ((k + 1) % 3)]
      const key = `${Math.min(a, b)}-${Math.max(a, b)}`
      edges.set(key, (edges.get(key) ?? 0) + 1)
    }
  assert.ok([...edges.values()].every((n) => n === 2))
  assert.equal(positions.length / 3 - edges.size + index.length / 3, 2)
})

test('puxar levanta, empurrar afunda', () => {
  const up = make()
  paint(up, 'pull', SIDE, 1)
  assert.ok(reach(up, SIDE) > 1.1)
  const down = make()
  paint(down, 'push', SIDE, 1)
  const hit = down.bvh.raycastFirst(new Ray(SIDE.clone().multiplyScalar(5), SIDE.clone().negate()), 2)
  assert.ok(hit.point.length() < 0.9)
})

test('mais pressão esculpe mais fundo', () => {
  const soft = make(), hard = make()
  paint(soft, 'pull', SIDE, 0.3)
  paint(hard, 'pull', SIDE, 1)
  assert.ok(reach(hard, SIDE) - 1 > 2 * (reach(soft, SIDE) - 1))
})

test('alisar reduz a saliência', () => {
  const m = make()
  paint(m, 'pull', SIDE, 1)
  const before = reach(m, SIDE)
  paint(m, 'smooth', SIDE.clone().multiplyScalar(before), 1, false, 40)
  assert.ok(reach(m, SIDE) < before - 0.02)
})

test('a simetria espelha os dois lados, inclusive no meio', () => {
  for (const at of [SIDE, new Vector3(0.1, 0, 0.995), new Vector3(0, 0, 1)]) {
    const m = make()
    paint(m, 'pull', at, 1, true)
    const p = m.positions
    // Compara com tolerância: procura o par espelhado mais próximo.
    let worst = 0
    for (let v = 0; v < m.count; v += 7) {
      let best = Infinity
      for (let w = 0; w < m.count; w++)
        best = Math.min(best, Math.hypot(p[v * 3] + p[w * 3], p[v * 3 + 1] - p[w * 3 + 1], p[v * 3 + 2] - p[w * 3 + 2]))
      worst = Math.max(worst, best)
    }
    assert.ok(worst < 1e-4, `diferença ${worst}`)
  }
})

test('desfazer e refazer voltam exatamente', () => {
  const m = make()
  const start = m.positions.slice()
  paint(m, 'pull', SIDE, 1, true)
  const sculpted = m.positions.slice()
  assert.ok(m.undo())
  assert.deepEqual(m.positions, start)
  assert.ok(m.redo())
  assert.deepEqual(m.positions, sculpted)
  assert.ok(m.undo())
  assert.equal(m.undo(), false)
})
