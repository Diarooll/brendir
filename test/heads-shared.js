// Dividido em partes (heads-1 a heads-4) pra rodarem ao mesmo tempo.
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildHead, HEADS } from '../src/heads.js'
import { openingAt, wearable } from '../src/hollow.js'
import { bounds, inspect } from '../src/shapes.js'

const volumeOf = ({ positions: p, index }) => {
  let v = 0
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i] * 3, b = index[i + 1] * 3, c = index[i + 2] * 3
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) + p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])
  }
  return v / 6
}

export const testHeads = (part) => {
  for (const id of Object.keys(HEADS).filter((_, i) => i % 4 === part))
  test(`cabeça e máscara: ${id}`, () => {
    const mesh = buildHead(id, true, 30000)
    const { eyes } = mesh.head
    assert.deepEqual(inspect(mesh), { closed: true, parts: 1 })
    const count = mesh.positions.length / 3
    assert.ok(count > 22000 && count < 40000, `${count} pontos`)
    assert.ok(mesh.fur.every(Number.isFinite))
    const { min, max } = bounds([mesh])
    assert.ok(max[0] < 1.58 && max[1] < 2.3 && min[1] > -1.33 && min[2] > -1.38, `cortada: ${min} ${max}`)

    const shell = wearable(mesh, 50000)
    assert.deepEqual(inspect(shell), { closed: true, parts: 1 })
    const ratio = volumeOf(shell) / volumeOf(mesh)
    assert.ok(ratio > 0.02 && ratio < 0.45, `volume da casca ${ratio}`)
    // Aberta atrás, e as pontas de cima (orelhas, chifres) continuam lá.
    for (let v = 0; v < shell.positions.length; v += 3) assert.ok(shell.positions[v + 2] > openingAt(shell.positions[v + 1]) - 0.03)
    assert.ok(Math.abs(bounds([shell]).max[1] - max[1]) < 0.06, 'cortou o topo')
    // Olhando de frente, nada na frente dos olhos.
    const p = shell.positions
    for (let v = 0; v < p.length; v += 3) assert.ok(Math.hypot(Math.abs(p[v]) - eyes[0], p[v + 1] - eyes[1]) > eyes[2] * 0.7)
  })
}
