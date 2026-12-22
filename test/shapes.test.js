import assert from 'node:assert/strict'
import test from 'node:test'
import { Matrix4, Vector3 } from 'three'
import { Model } from '../src/model.js'
import { buildSphere } from '../src/sculpt.js'
import { bounds, buildShape, fuse, inspect, mirrorMesh, SHAPES, toSTL } from '../src/shapes.js'

const ball = (x = 0, y = 0, z = 0, r = 1) => {
  const s = buildSphere(4)
  for (let i = 0; i < s.positions.length; i += 3) {
    s.positions[i] = s.positions[i] * r + x
    s.positions[i + 1] = s.positions[i + 1] * r + y
    s.positions[i + 2] = s.positions[i + 2] * r + z
  }
  return { ...s, mask: new Float32Array(s.positions.length / 3) }
}
/** Lê o STL como um fatiador leria. */
const readSTL = (bytes) => {
  const view = new DataView(bytes.buffer)
  const n = view.getUint32(80, true)
  assert.equal(bytes.length, 84 + n * 50)
  const min = [1e9, 1e9, 1e9], max = [-1e9, -1e9, -1e9]
  let volume = 0
  for (let t = 0; t < n; t++) {
    const f = Array.from({ length: 12 }, (_, i) => view.getFloat32(84 + t * 50 + i * 4, true))
    const [a, b, c] = [3, 6, 9].map((i) => new Vector3(f[i], f[i + 1], f[i + 2]))
    for (const v of [a, b, c]) v.toArray().forEach((x, k) => { min[k] = Math.min(min[k], x); max[k] = Math.max(max[k], x) })
    volume += a.dot(b.clone().cross(c)) / 6
  }
  return { min, max, volume }
}

for (const kind of Object.keys(SHAPES))
  test(`forma pronta fechada e inteira: ${kind}`, () => {
    const m = buildShape(kind)
    assert.deepEqual(inspect(m), { closed: true, parts: 1 })
    const { min, max } = bounds([m])
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(min[k] + max[k]) < 0.02 && max[k] > 0.2)
  })

test('fundir junta peças encostadas, inclusive uma espelhada', () => {
  const ear = ball(0.7, 0.7, 0, 0.5)
  const solid = fuse([ball(), ear, mirrorMesh(ear)], 20000)
  assert.deepEqual(inspect(solid), { closed: true, parts: 1 })
  const { min, max } = bounds([solid])
  assert.ok(Math.abs(max[0] - 1.2) < 0.02 && Math.abs(min[0] + 1.2) < 0.02)
})

test('avisa quando sobra parte solta e quando a malha está aberta', () => {
  assert.equal(inspect(fuse([ball(), ball(3)], 20000)).parts, 2)
  const open = ball()
  assert.equal(inspect({ ...open, index: open.index.slice(3) }).closed, false)
})

test('STL sai na altura pedida, em pé e apoiado na mesa', () => {
  const m = ball(5, 2, -3)
  for (let i = 1; i < m.positions.length; i += 3) m.positions[i] *= 2 // mais alto que largo
  const { min, max, volume } = readSTL(toSTL(m, 80))
  assert.ok(Math.abs(max[2] - 80) < 0.01 && Math.abs(min[2]) < 0.01)
  assert.ok(Math.abs(max[0] - 20) < 0.1 && Math.abs(min[0] + 20) < 0.1)
  assert.ok(volume > 0, 'triângulos virados pra fora')
})

test('histórico geral atravessa peças, transformação e fusão', () => {
  const model = new Model([{ name: 'Bola 1', mesh: ball() }])
  const [first] = model.pieces
  const start = first.sculpt.positions.slice()
  const second = model.add('Bola', ball(1))
  assert.equal(second.name, 'Bola 2')
  second.sculpt.transform(new Matrix4().makeTranslation(0, 1, 0))
  model.changed(second)
  const moved = second.sculpt.positions.slice()
  first.sculpt.beginStroke()
  first.sculpt.dab('pull', { center: new Vector3(0, 0, 1), normal: new Vector3(0, 0, 1), radius: 0.4, symmetry: true }, 1)
  first.sculpt.endStroke()
  model.changed(first)
  model.replaceAll('Peça 1', fuse(model.meshes, 5000))
  assert.equal(model.pieces.length, 1)
  for (let i = 0; i < 4; i++) assert.ok(model.undo())
  assert.equal(model.undo(), false)
  assert.deepEqual(model.pieces, [first])
  assert.deepEqual(first.sculpt.positions, start)
  for (let i = 0; i < 3; i++) assert.ok(model.redo())
  assert.deepEqual(model.pieces, [first, second])
  assert.deepEqual(second.sculpt.positions, moved)
  assert.notDeepEqual(first.sculpt.positions, start)
  assert.ok(model.remove(second))
  assert.ok(model.remove(first)) // dá pra excluir até a última
  assert.equal(model.selected, null)
  assert.ok(model.undo())
  assert.equal(model.selected, first)
})

test('renomear entra no histórico e ignora nome vazio', () => {
  const model = new Model([{ name: 'Bola 1', mesh: ball() }])
  const [piece] = model.pieces
  assert.equal(model.rename(piece, '   '), false)
  assert.equal(model.rename(piece, 'Bola 1'), false)
  assert.ok(model.rename(piece, ' Cabeça da raposa '))
  assert.equal(piece.name, 'Cabeça da raposa')
  model.undo()
  assert.equal(piece.name, 'Bola 1')
  model.redo()
  assert.equal(piece.name, 'Cabeça da raposa')
})
