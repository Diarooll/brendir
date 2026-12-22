import assert from 'node:assert/strict'
import test from 'node:test'
import { Vector3 } from 'three'
import { FreeCamera } from '../src/camera.js'

const make = () => {
  const view = new FreeCamera({ clientHeight: 800, clientWidth: 1200, getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 800 }) })
  view.resize()
  return view
}
const settle = (view) => { view.update(Infinity); return view }
const onScreen = (view, point) => point.clone().project(view.camera)

test('girar não entorta o horizonte e passa por cima sem travar', () => {
  const view = make()
  let overTop = false
  for (let i = 0; i < 200; i++) {
    view.rotate(17, 11)
    settle(view)
    const side = new Vector3(1, 0, 0).applyQuaternion(view.camera.quaternion)
    assert.ok(Math.abs(side.y) < 1e-6, 'horizonte reto')
    overTop ||= new Vector3(0, 1, 0).applyQuaternion(view.camera.quaternion).y < 0
  }
  assert.ok(overTop)
})

test('o ponto tocado fica parado na tela enquanto gira', () => {
  const view = settle(make())
  const point = new Vector3(0.5, 0.3, 0.8)
  const before = onScreen(view, point)
  view.hold(point)
  view.rotate(120, -60)
  assert.ok(onScreen(settle(view), point).distanceTo(before) < 1e-4)
})

test('zoom vai em direção ao cursor', () => {
  const view = settle(make())
  const point = new Vector3(0.7, 0.4, 0).applyQuaternion(view.camera.quaternion)
  const before = onScreen(view, point)
  view.zoom(0.5, (before.x + 1) * 600, (1 - before.y) * 400)
  const after = onScreen(settle(view), point)
  assert.ok(Math.hypot(after.x - before.x, after.y - before.y) < 1e-3)
})

test('cada lado do cubo mostra o lado certo', () => {
  for (const side of [[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]].map((s) => new Vector3(...s))) {
    const view = make()
    view.reset(new Vector3(), 1, side)
    settle(view)
    assert.ok(view.camera.position.clone().normalize().distanceTo(side) < 1e-6)
  }
})

test('teclado: W aproxima, D leva a câmera pra direita, E sobe', () => {
  const view = settle(make())
  const start = { ...view.goal, target: view.goal.target.clone() }
  view.walk(0, 0, 1, 0.5)
  assert.ok(view.goal.distance < start.distance)
  view.walk(1, 0, 0, 0.5)
  assert.ok(view.goal.target.x > start.target.x)
  view.walk(0, 1, 0, 0.5)
  assert.ok(view.goal.target.y > start.target.y)
})

test('modo Reta não tem perspectiva e mantém o enquadramento', () => {
  const view = settle(make())
  const right = new Vector3(1, 0, 0).applyQuaternion(view.camera.quaternion)
  const back = new Vector3(0, 0, 1).applyQuaternion(view.camera.quaternion)
  const width = (depth) => onScreen(view, right.clone().addScaledVector(back, depth)).x
  const middle = width(0)
  assert.ok(width(1) / width(-1) > 1.3)
  view.setMode('flat')
  settle(view)
  assert.ok(Math.abs(width(0) - middle) < 1e-3)
  assert.ok(Math.abs(width(1) / width(-1) - 1) < 0.03)
})

test('modo Livre inclina, e voltar pro Normal endireita', () => {
  const view = make()
  const tilt = () => Math.abs(new Vector3(1, 0, 0).applyQuaternion(settle(view).camera.quaternion).y)
  view.setMode('free')
  view.rotate(100, 80)
  view.rotate(100, 80)
  assert.ok(tilt() > 0.05)
  view.setMode('orbit')
  assert.ok(tilt() < 1e-6)
})

test('modo Voo olha em volta sem sair do lugar e anda pra frente', () => {
  const view = settle(make())
  view.setMode('fly')
  const place = view.camera.position.clone()
  view.hold(new Vector3(0.5, 0, 0))
  view.rotate(150, 40)
  assert.ok(settle(view).camera.position.distanceTo(place) < 1e-6)
  const ahead = view.camera.getWorldDirection(new Vector3())
  view.walk(0, 0, 1, 0.5)
  const moved = settle(view).camera.position.clone().sub(place)
  assert.ok(moved.length() > 0.5 && moved.normalize().distanceTo(ahead) < 1e-6)
})
