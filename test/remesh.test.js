import assert from 'node:assert/strict'
import test from 'node:test'
import { remesh } from '../src/remesh.js'
import { buildSphere } from '../src/sculpt.js'

/** Quantas arestas não pertencem a exatamente dois triângulos, e quantas têm lado solto. */
export function edgeReport(index) {
  const edges = new Map()
  for (let i = 0; i < index.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const a = index[i + k], b = index[i + ((k + 1) % 3)]
      const key = Math.min(a, b) * 2 ** 26 + Math.max(a, b)
      const e = edges.get(key) ?? { n: 0, turn: 0 }
      e.n++
      e.turn += a < b ? 1 : -1
      edges.set(key, e)
    }
  let odd = 0, open = 0
  for (const e of edges.values()) {
    if (e.n !== 2) odd++
    if (e.turn !== 0) open++
  }
  return { odd, open, edges: edges.size }
}
const volume = ({ positions: p, index }) => {
  let v = 0
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3]
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) + p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])
  }
  return v / 6
}
const lengths = ({ positions: p, index }) => {
  const out = []
  for (let i = 0; i < index.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const a = index[i + k] * 3, b = index[i + ((k + 1) % 3)] * 3
      out.push(Math.hypot(p[a] - p[b], p[a + 1] - p[b + 1], p[a + 2] - p[b + 2]))
    }
  return out.sort((x, y) => x - y)
}

test('esfera refeita continua fechada, do mesmo tamanho e com o número pedido de pontos', () => {
  const m = remesh(buildSphere(5), 20000)
  assert.deepEqual({ ...edgeReport(m.index), edges: 0 }, { odd: 0, open: 0, edges: 0 })
  assert.ok(Math.abs(volume(m) - (4 / 3) * Math.PI) < 0.02, `volume ${volume(m)}`)
  const count = m.positions.length / 3
  assert.ok(count > 15000 && count < 25000, `${count} pontos`)
})

test('orelha esticada volta a ter triângulos parecidos', () => {
  const s = buildSphere(5)
  const p = s.positions
  for (let i = 0; i < p.length; i += 3) if (p[i + 1] > 0.8) p[i + 1] += (p[i + 1] - 0.8) * 12
  const before = lengths(s), after = remesh(s, 20000)
  const l = lengths(after)
  const ratio = (a) => a.at(-1) / a[a.length >> 1]
  assert.ok(ratio(before) > 5)
  assert.ok(ratio(l) < 3, `ainda esticada: ${ratio(l)}`)
  assert.equal(edgeReport(after.index).open, 0)
  assert.ok(Math.abs(volume(after) / volume(s) - 1) < 0.02)
})

test('partes sobrepostas viram uma peça só, sem parede interna', () => {
  const a = buildSphere(4), b = buildSphere(4)
  const n = a.positions.length / 3
  const positions = new Float32Array([...a.positions, ...b.positions.map((x, i) => (i % 3 === 1 ? x + 1 : x))])
  const index = new Uint32Array([...a.index, ...b.index.map((i) => i + n)])
  const m = remesh({ positions, index }, 20000)
  // União de duas esferas de raio 1 a distância 1.
  const union = (8 / 3) * Math.PI - (Math.PI * 5) / 12
  assert.ok(Math.abs(volume(m) - union) < 0.04, `volume ${volume(m)} esperado ${union}`)
  assert.equal(edgeReport(m.index).open, 0)
})

test('forma cheia de ruído não abre buracos', () => {
  const s = buildSphere(5)
  let seed = 7
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  for (let i = 0; i < s.positions.length; i++) s.positions[i] *= 1 + (random() - 0.5) * 0.25
  const r = edgeReport(remesh(s, 30000).index)
  assert.equal(r.open, 0)
  assert.ok(r.odd < r.edges * 0.001, `${r.odd} arestas irregulares`)
})

test('a máscara acompanha a malha nova', () => {
  const s = buildSphere(5)
  const mask = new Float32Array(s.positions.length / 3).map((_, v) => (s.positions[v * 3] > 0 ? 1 : 0))
  const m = remesh({ ...s, mask }, 20000)
  for (let v = 0; v < m.mask.length; v++) {
    if (m.positions[v * 3] > 0.1) assert.ok(m.mask[v] > 0.99)
    if (m.positions[v * 3] < -0.1) assert.ok(m.mask[v] < 0.01)
  }
})
