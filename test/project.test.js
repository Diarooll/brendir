import assert from 'node:assert/strict'
import test from 'node:test'
import { packProject, unpackProject } from '../src/project.js'
import { buildSphere } from '../src/sculpt.js'

const piece = (name, detail) => {
  const s = buildSphere(detail)
  return { name, mesh: { ...s, mask: new Float32Array(s.positions.length / 3).fill(0.25), layers: [], active: -1 } }
}

test('salvar e abrir devolve as mesmas peças', async () => {
  const pieces = [piece('Bola 1', 3), piece('Cápsula 1', 2), piece('Orelha é ç 🦊', 1)]
  const { mesh } = pieces[1]
  mesh.layers = [{ name: 'Pelo', weight: 0.5, visible: false, data: mesh.positions.map((x) => x / 10) }]
  mesh.active = 0
  mesh.grain = 0.02
  const project = { pieces, color: '#e9e5df', fur: { length: 45, volume: 55, curl: 15, visible: true } }
  assert.deepEqual(await unpackProject(await packProject(project)), project)
})

test('abre projetos da versão 1, de uma peça só', async () => {
  const { mesh } = piece('Bola 1', 3)
  const header = new TextEncoder().encode(
    JSON.stringify({ magic: 'ESCULTURA', version: 1, vertices: mesh.mask.length, triangles: mesh.index.length / 3 }).padEnd(256),
  )
  const stream = new Blob([header, mesh.positions, mesh.index, mesh.mask]).stream().pipeThrough(new CompressionStream('gzip'))
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer())
  assert.deepEqual(await unpackProject(bytes), { pieces: [{ name: 'Bola 1', mesh }], color: undefined, fur: undefined })
})

test('arquivo errado ou cortado dá erro claro', async () => {
  const good = await packProject({ pieces: [piece('Bola 1', 3)] })
  await assert.rejects(unpackProject(new Uint8Array([1, 2, 3])), /não é um projeto/)
  await assert.rejects(unpackProject(good.slice(0, good.length / 2)), /não é um projeto/)
  const bad = piece('Bola 1', 3)
  bad.mesh.index[0] = 999999
  await assert.rejects(unpackProject(await packProject({ pieces: [bad] })), /não é um projeto/)
})

test('pelo, pintura e cabeça voltam do arquivo', async () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1])
  const index = new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3])
  const fur = Float32Array.from({ length: 32 }, (_, i) => i / 32)
  const head = { eyes: [0.3, 0.1, 0.12], matrix: Array.from({ length: 16 }, (_, i) => i), worn: true }
  const settings = { length: 10, volume: 20, curl: 30, visible: false }
  const bytes = await packProject({ color: '#ffffff', fur: settings, pieces: [{ name: 'A', mesh: { positions, index, mask: new Float32Array(4), fur, head } }] })
  const back = await unpackProject(bytes)
  assert.deepEqual(back.pieces[0].mesh.fur, fur)
  assert.deepEqual(back.pieces[0].mesh.head, head)
  assert.deepEqual(back.fur, settings)
})
