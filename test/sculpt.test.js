import assert from 'node:assert/strict'
import test from 'node:test'
import { Matrix4, Ray, Vector3 } from 'three'
import { remesh } from '../src/remesh.js'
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
  for (let i = 0; i < times; i++) {
    m.dab(brush, { center: at, normal: at.clone().normalize(), radius: 0.4, symmetry }, strength)
    m.flush()
  }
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

test('puxar várias vezes sobe a área toda do círculo, e a dureza alarga a ponta', () => {
  const width = (radius, hardness) => {
    const m = make()
    m.beginStroke()
    for (let i = 0; i < 15; i++) {
      const hit = m.bvh.raycastFirst(new Ray(SIDE.clone().multiplyScalar(9), SIDE.clone().negate()), 0)
      m.dab('pull', { center: hit.point, normal: hit.face.normal, radius, hardness, symmetry: false }, 1)
      m.flush()
    }
    m.endStroke()
    const half = 1 + (reach(m, SIDE) - 1) / 2
    let widest = 0
    for (let i = 0; i < m.count; i++) {
      const v = new Vector3().fromArray(m.positions, i * 3), along = v.dot(SIDE)
      if (Math.abs(along - half) < radius * 0.15) widest = Math.max(widest, Math.sqrt(v.lengthSq() - along * along))
    }
    return widest / radius
  }
  for (const radius of [0.3, 0.6]) {
    const soft = width(radius, 0.2), middle = width(radius, 0.5), hard = width(radius, 1)
    assert.ok(middle > 0.55, `largura ${middle}`)
    assert.ok(soft < middle - 0.03 && hard > middle + 0.08, `${soft} ${middle} ${hard}`)
  }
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

const asymmetry = (m) => {
  const p = m.positions
  let worst = 0
  for (let v = 0; v < m.count; v += 11) {
    let best = Infinity
    for (let w = 0; w < m.count; w++)
      best = Math.min(best, Math.hypot(p[v * 3] + p[w * 3], p[v * 3 + 1] - p[w * 3 + 1], p[v * 3 + 2] - p[w * 3 + 2]))
    worst = Math.max(worst, best)
  }
  return worst
}
const grab = (m, at, delta, symmetry) => {
  m.beginStroke()
  m.beginGrab({ center: at, normal: at.clone().normalize(), radius: 0.5, symmetry })
  m.moveGrab(delta.clone().multiplyScalar(0.5))
  m.moveGrab(delta)
  m.flush()
  return m.endStroke()
}

for (const brush of ['pull', 'push', 'smooth', 'inflate', 'clay', 'crease', 'flatten'])
  test(`simetria e desfazer: ${brush}`, () => {
    for (const at of [SIDE, new Vector3(0.1, 0, 0.995), new Vector3(0, 0, 1)]) {
      const m = make()
      const start = m.positions.slice()
      paint(m, brush, at, 1, true)
      assert.notDeepEqual(m.positions, start)
      assert.ok(m.positions.every(Number.isFinite))
      assert.ok(asymmetry(m) < 2e-4, `diferença ${asymmetry(m)}`)
      m.undo()
      assert.deepEqual(m.positions, start)
    }
  })

test('agarrar leva a forma até a caneta, dos dois lados, e avisa que esticou', () => {
  const m = make()
  const result = grab(m, SIDE.clone(), new Vector3(0.6, 0, 0.8), true)
  assert.ok(Math.abs(reach(m, SIDE) - 2) < 0.02, `chegou em ${reach(m, SIDE)}`)
  assert.ok(asymmetry(m) < 2e-4)
  assert.ok(result.stretched)
})

test('achatar deixa plano, vincar afunda, inflar e argila crescem', () => {
  const height = (brush) => {
    const m = make()
    paint(m, brush, SIDE, 1, false, 6)
    return m.bvh.raycastFirst(new Ray(SIDE.clone().multiplyScalar(5), SIDE.clone().negate()), 2).point.length()
  }
  assert.ok(height('flatten') < 0.99)
  assert.ok(height('crease') < 0.95)
  assert.ok(height('inflate') > 1.05)
  assert.ok(height('clay') > 1.05)
})

test('a máscara protege, pode ser invertida, limpa e desfeita', () => {
  const m = make()
  paint(m, 'mask', SIDE, 1, false, 8)
  assert.ok(Math.max(...m.mask) === 1)
  const start = m.positions.slice()
  paint(m, 'pull', SIDE, 1)
  for (let v = 0; v < m.count; v++)
    if (m.mask[v] === 1) assert.equal(m.positions[v * 3], start[v * 3])
  const painted = m.mask.slice()
  m.changeMask((x) => 1 - x)
  assert.ok(Math.min(...m.mask) === 0 && m.mask[0] === 1 - painted[0])
  m.changeMask(() => 0)
  assert.ok(m.mask.every((x) => x === 0))
  m.undo()
  m.undo()
  for (let v = 0; v < m.count; v++) assert.ok(Math.abs(m.mask[v] - painted[v]) < 1e-6)
})

test('pincel não atravessa uma parede fina', () => {
  const s = buildSphere(5)
  for (let i = 2; i < s.positions.length; i += 3) s.positions[i] *= 0.05
  const m = new SculptMesh(s)
  const back = reach(m, new Vector3(0, 0, -1))
  m.beginStroke()
  m.dab('push', { center: new Vector3(0, 0, 0.05), normal: new Vector3(0, 0, 1), radius: 0.4, symmetry: false }, 0.5)
  m.endStroke()
  assert.ok(Math.abs(reach(m, new Vector3(0, 0, -1)) - back) < 1e-6)
})

test('desfaz através de uma malha refeita', () => {
  const m = make()
  paint(m, 'pull', SIDE, 1)
  const sculpted = m.positions.slice()
  m.replace(remesh(m.data, 5000))
  paint(m, 'push', SIDE, 1)
  m.undo()
  m.undo()
  assert.deepEqual(m.positions, sculpted)
  m.undo()
  assert.ok(Math.abs(reach(m, SIDE) - 1) < 1e-3)
  m.redo()
  m.redo()
  m.redo()
  assert.notEqual(m.count, sculpted.length / 3)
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

const near = (a, b, limit = 1e-5) => {
  let worst = 0
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]))
  assert.ok(worst < limit, `diferença ${worst}`)
}

test('camada guarda só o que foi esculpido nela, com esconder e intensidade', () => {
  const m = make()
  const start = m.positions.slice()
  m.addLayer('Camada 1')
  paint(m, 'pull', SIDE, 1)
  const full = m.positions.slice()
  m.changeLayer(0, { visible: false })
  near(m.positions, start)
  assert.equal(m.canSculpt, false)
  m.changeLayer(0, { visible: true, weight: 0.5 })
  near(m.positions, start.map((x, i) => (x + full[i]) / 2))
  // Esculpir com meia intensidade guarda o dobro, e a forma na tela não pula.
  paint(m, 'inflate', new Vector3(0, 1, 0), 1)
  const mixed = m.positions.slice()
  m.changeLayer(0, { weight: 0.5 })
  near(m.positions, mixed)
  m.removeLayer(0)
  near(m.positions, start)
  assert.equal(m.active, -1)
})

test('desfazer e refazer tudo com camadas volta ao mesmo lugar', () => {
  const m = make()
  const start = m.positions.slice()
  paint(m, 'pull', SIDE, 1)
  m.addLayer('A')
  paint(m, 'push', new Vector3(0, 1, 0), 1)
  m.addLayer('B')
  paint(m, 'clay', new Vector3(0, 0, 1), 1)
  m.changeLayer(0, { weight: 0.3 })
  m.transform(new Matrix4().makeRotationY(1).setPosition(1, 2, 3))
  paint(m, 'inflate', new Vector3(1, 3, 3), 1)
  m.bakeLayer(0)
  m.replace(remesh(m.data, 5000))
  assert.equal(m.layers.length, 0)
  const end = m.positions.slice()
  let steps = 0
  while (m.undo()) steps++
  near(m.positions, start)
  assert.equal(m.layers.length, 0)
  for (let i = 0; i < steps; i++) assert.ok(m.redo())
  near(m.positions, end)
  assert.equal(steps, 10)
})

test('girar a peça gira as camadas junto', () => {
  const m = make()
  const plain = make()
  m.addLayer('A')
  paint(m, 'pull', SIDE, 1)
  const turn = new Matrix4().makeRotationX(0.7).setPosition(0, 1, 0)
  m.transform(turn)
  plain.transform(turn)
  m.changeLayer(0, { visible: false })
  near(m.positions, plain.positions)
})

test('juntar camada mantém a forma', () => {
  const m = make()
  m.addLayer('A')
  paint(m, 'pull', SIDE, 1)
  const shape = m.positions.slice()
  m.bakeLayer(0)
  assert.deepEqual(m.positions, shape)
  assert.equal(m.layers.length, 0)
  m.undo()
  m.changeLayer(0, { visible: false })
  assert.ok(Math.abs(reach(m, SIDE) - 1) < 1e-3)
})

test('pintar muda só a cor, com simetria e desfazer', () => {
  const ball = buildSphere(4)
  const sculpt = new SculptMesh(ball)
  const before = sculpt.positions.slice()
  const at = { center: new Vector3(0.6, 0, 0.8), normal: new Vector3(0.6, 0, 0.8), radius: 0.3, symmetry: true, color: [1, 0, 0] }
  sculpt.beginStroke()
  for (let i = 0; i < 12; i++) sculpt.dab('paint', at, 1)
  assert.ok(sculpt.endStroke().changed)
  assert.deepEqual(sculpt.positions, before)
  const near = (x) => {
    let best = 0, distance = Infinity
    for (let v = 0; v < sculpt.count; v++) {
      const d = Math.hypot(before[v * 3] - x, before[v * 3 + 1], before[v * 3 + 2] - 0.8)
      if (d < distance) [best, distance] = [v, d]
    }
    return [...sculpt.fur.slice(best * 8, best * 8 + 8)]
  }
  for (const x of [0.6, -0.6]) {
    const [amount, , , , r, g, , cover] = near(x)
    assert.equal(amount, 0)
    assert.ok(r > 0.99 && g < 0.01 && cover > 0.95)
  }
  sculpt.undo()
  assert.ok(near(0.6)[7] === 0)
  sculpt.redo()
  assert.ok(near(0.6)[7] > 0.95)
})

test('empurrar uma ponta de volta não vira a malha do avesso', () => {
  const m = new SculptMesh(buildSphere(6))
  const up = new Vector3(0, 1, 0), out = new Vector3(-0.8, 0, 0.6)
  const stroke = (brush, view, times, wobble) => {
    m.beginStroke()
    for (let i = 0; i < times; i++) {
      const from = view.clone().multiplyScalar(6).addScaledVector(out, wobble * Math.sin(i * 0.9)).addScaledVector(up, wobble * Math.cos(i * 0.7))
      const hit = m.bvh.raycastFirst(new Ray(from, view.clone().negate()), 2)
      if (hit) m.dab(brush, { center: hit.point, normal: hit.face.normal, radius: 0.25, symmetry: false }, 1)
      m.flush()
    }
    m.endStroke()
  }
  stroke('pull', SIDE, 40, 0.06)
  const top = reach(m, SIDE)
  for (let k = 0; k < 5; k++) stroke('push', SIDE, 30, 0.12)
  assert.ok(reach(m, SIDE) < top - 0.1)
  // Dobra: dois triângulos vizinhos apontando pra lados opostos.
  const at = (i) => new Vector3().fromArray(m.positions, i * 3)
  const seen = new Map()
  let folds = 0
  for (let t = 0; t < m.index.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => at(m.index[t + k]))
    const normal = b.sub(a).cross(c.sub(a)).normalize()
    for (let k = 0; k < 3; k++) {
      const v = m.index[t + k], w = m.index[t + ((k + 1) % 3)]
      const key = Math.min(v, w) + '-' + Math.max(v, w)
      if (seen.has(key)) folds += seen.get(key).dot(normal) < -0.2
      else seen.set(key, normal)
    }
  }
  assert.ok(folds < 5, `${folds} dobras`)
})

test('traço que cruza o meio com simetria não deixa parede no centro', () => {
  for (const brush of ['pull', 'push', 'inflate', 'clay', 'crease']) {
    const m = new SculptMesh(buildSphere(6))
    const cast = (x) => m.bvh.raycastFirst(new Ray(new Vector3(x, 0.1, 6), new Vector3(0, 0, -1)), 2)
    m.beginStroke()
    for (let i = 0; i <= 20; i++) {
      const hit = cast(-0.4 + 0.04 * i)
      m.dab(brush, { center: hit.point, normal: hit.face.normal, radius: 0.2, symmetry: true }, 0.8)
      m.flush()
    }
    m.endStroke()
    const change = (x) => Math.abs(cast(x).point.length() - 1)
    assert.ok(change(0) > change(0.15) * 0.85, `${brush}: ${change(0)} no meio, ${change(0.15)} ao lado`)
  }
})

/** Caneta rabiscando num ponto da tela, com a câmera na frente. Devolve por onde ela passou na forma do começo. */
const scribble = (m, brush, x, y, { times = 50, wobble = 0.08, radius = 0.2, strength = 0.8 } = {}) => {
  const eye = new Vector3(0, 0, 5)
  const start = new SculptMesh({ positions: m.positions.slice(), index: m.index.slice() })
  const path = []
  m.beginStroke()
  for (let i = 0; i < times; i++) {
    const to = new Vector3(x + wobble * Math.sin(i * 0.45), y + wobble * Math.cos(i * 0.31), 0.95).sub(eye).normalize()
    const ray = new Ray(eye, to)
    const hit = m.bvh.raycastFirst(ray, 0), under = start.bvh.raycastFirst(ray, 0)
    if (!hit || !under || hit.point.z > 4.4) continue
    path.push(under.point, new Vector3(-under.point.x, under.point.y, under.point.z))
    m.dab(brush, { center: hit.point, normal: hit.face.normal, radius, symmetry: true, hardness: 0.5, ray }, strength)
    m.flush()
  }
  return path
}

for (const brush of ['pull', 'clay'])
  test(`insistir num ponto não mexe em outras áreas: ${brush}`, () => {
    for (const [x, y] of [[0, 0], [0.35, 0.1], [0.6, 0.3]]) {
      const m = new SculptMesh(buildSphere(6))
      const before = m.positions.slice()
      const path = scribble(m, brush, x, y)
      m.endStroke()
      let far = 0, top = 0
      for (let i = 0; i < before.length; i += 3) {
        const v = new Vector3().fromArray(before, i), moved = v.distanceTo(new Vector3().fromArray(m.positions, i))
        top = Math.max(top, moved)
        if (path.every((p) => p.distanceTo(v) > 0.22)) far = Math.max(far, moved)
      }
      assert.ok(top > 0.2, `subiu ${top}`)
      assert.ok(far < 1e-3, `mexeu ${far} fora do círculo, em ${x}, ${y}`)
    }
  })

test('onde estica, a malha ganha pontos sem mudar a base, e desfaz junto com o traço', () => {
  const m = new SculptMesh(buildSphere(6))
  m.addLayer('Bico')
  const start = m.positions.slice()
  scribble(m, 'pull', 0.3, 0, { times: 60 })
  assert.ok(m.endStroke().stretched)
  const { count } = m
  assert.ok(m.refine())
  assert.ok(m.count > count)
  // Continua fechada: toda aresta tem a sua contrária, uma vez só.
  const edges = new Set()
  for (let i = 0; i < m.index.length; i += 3) for (let k = 0; k < 3; k++) edges.add(`${m.index[i + k]}-${m.index[i + ((k + 1) % 3)]}`)
  assert.equal(edges.size, m.index.length)
  assert.ok([...edges].every((e) => edges.has(e.split('-').reverse().join('-'))))
  // Escondendo a camada, volta a bola lisa.
  m.changeLayer(0, { visible: false })
  for (let v = 0; v < m.count; v++) assert.ok(Math.abs(Math.hypot(...m.positions.subarray(v * 3, v * 3 + 3)) - 1) < 0.01)
  m.undo()
  m.undo()
  assert.equal(m.count, count)
  assert.deepEqual(m.positions, start)
  assert.ok(m.layers[0].data.every((x) => Math.abs(x) < 1e-6))
  m.redo()
  assert.ok(m.count > count)
})

test('alisar tira o relevo, e mais força tira mais', () => {
  const left = (strength) => {
    const m = new SculptMesh(buildSphere(6))
    const top = () => m.bvh.raycastFirst(new Ray(new Vector3(0, 0, 5), new Vector3(0, 0, -1)), 0)
    const dab = (brush, radius, power) => {
      const hit = top()
      m.dab(brush, { center: hit.point, normal: hit.face.normal, radius, symmetry: false }, power)
      m.flush()
    }
    m.beginStroke()
    dab('pull', 0.12, 3)
    const before = top().point.z - 1
    for (let i = 0; i < 6; i++) dab('smooth', 0.4, strength)
    m.endStroke()
    return (top().point.z - 1) / before
  }
  const [weak, middle, strong] = [0.25, 0.8, 1.6].map(left)
  assert.ok(weak > middle + 0.1 && middle > strong + 0.1, `${weak} ${middle} ${strong}`)
  assert.ok(strong < 0.35)
})

test('a força muda quanto um traço afunda e levanta', () => {
  for (const brush of ['push', 'pull']) {
    const [weak, middle, strong] = [0.25, 0.5, 1].map((force) => {
      const m = new SculptMesh(buildSphere(6))
      const down = new Vector3(0, 0, -1)
      m.beginStroke()
      for (let i = 0; i < 60; i++) {
        const ray = new Ray(new Vector3(0.05 * Math.sin(i), 0.05 * Math.cos(i), 5), down)
        const hit = m.bvh.raycastFirst(ray, 0)
        m.dab(brush, { center: hit.point, normal: hit.face.normal, radius: 0.25, symmetry: false, hardness: force, ray }, 0.6 * (force * 2) ** 1.5 * 0.5)
        m.flush()
      }
      m.endStroke()
      return Math.abs(m.bvh.raycastFirst(new Ray(new Vector3(0, 0, 5), down), 0).point.z - 1)
    })
    assert.ok(middle > weak * 1.8 && strong > middle * 1.8, `${brush}: ${weak} ${middle} ${strong}`)
  }
})
