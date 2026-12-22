import assert from 'node:assert/strict'
import test from 'node:test'
import { Vector3 } from 'three'
import { FreeCamera } from '../src/camera.js'
import { Gizmo } from '../src/gizmo.js'

function setup(side = new Vector3(0, 0, 1)) {
  const element = { clientWidth: 1000, clientHeight: 800, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }) }
  const view = new FreeCamera(element)
  view.resize()
  view.reset(new Vector3(), 1, side)
  view.update(Infinity)
  view.camera.updateMatrixWorld()
  const gizmo = new Gizmo(view, { style: {}, offsetWidth: 40, offsetHeight: 20 })
  gizmo.show(new Vector3())
  return gizmo
}
const near = (a, b, e = 0.02) => assert.ok(Math.abs(a - b) < e, `${a} devia ser ${b}`)

test('seta do X move só no X', () => {
  const g = setup()
  assert.ok(g.begin(500 + 84 * 1.1, 400))
  assert.equal(g.drag.handle.name, 'move0')
  const m = g.move(500 + 84 * 2.1, 380).elements
  near(m[12], g.scale)
  near(m[13], 0)
  near(m[14], 0)
})

test('círculo de fora gira um quarto de volta, e continua contando além de meia volta', () => {
  const g = setup()
  const at = (deg) => [500 + 84 * 1.16 * Math.cos((deg * Math.PI) / 180), 400 - 84 * 1.16 * Math.sin((deg * Math.PI) / 180)]
  assert.ok(g.begin(...at(20)))
  assert.equal(g.drag.handle.name, 'turnView')
  const p = new Vector3(1, 0, 0).applyMatrix4(g.move(...at(110)))
  near(p.x, 0)
  near(p.y, 1)
  for (const deg of [170, 230, 290]) g.move(...at(deg))
  assert.equal(g.label.textContent, '270°')
})

test('círculo visto de lado também gira', () => {
  const g = setup()
  assert.ok(g.begin(500, 400 - 84 * 0.6))
  g.end()
  // Longe da seta verde: o arco vermelho (X) passa na vertical, o verde (Y) na horizontal.
  assert.ok(g.begin(500 - 84 * 0.6, 400))
  assert.equal(g.drag.handle.name, 'turn1')
  const p = new Vector3(0, 0, 1).applyMatrix4(g.move(500 + 84 * 0.4, 400))
  assert.ok(p.x > 0.7 && Math.abs(p.y) < 1e-6)
})

test('cubo estica um eixo e a bolinha do canto muda tudo', () => {
  const g = setup()
  assert.ok(g.begin(500 + 84 * 1.72, 400))
  assert.equal(g.drag.handle.name, 'size0')
  let e = g.move(500 + 84 * 3.44, 400).elements
  near(e[0], 2)
  near(e[5], 1)
  g.end()
  g.update()
  assert.ok(g.begin(500 + 84 * 1.24, 400 - 84 * 1.24))
  assert.equal(g.drag.handle.name, 'sizeAll')
  e = g.move(500 + 84 * 0.62, 400 - 84 * 0.62).elements
  for (const i of [0, 5, 10]) near(e[i], 0.5)
})

test('fora das alças não pega nada', () => {
  assert.equal(setup().begin(900, 100), false)
})

test('com a peça fora do meio, a fatia do giro fica no mesmo plano do círculo', () => {
  const g = setup()
  g.show(new Vector3(0.8, 0.4, 0))
  const [x, y] = g.handles.get('turnView').line[0]
  assert.ok(g.begin(x, y))
  g.move(x - 20, y - 60)
  const facing = (o) => new Vector3(0, 0, 1).applyQuaternion(o.quaternion)
  near(facing(g.slice).dot(facing(g.handles.get('turnView').group)), 1, 1e-6)
})
