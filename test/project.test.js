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
  const project = { pieces, color: '#e9e5df' }
  assert.deepEqual(await unpackProject(await packProject(project)), project)
})

test('abre projetos da versão 1, de uma peça só', async () => {
  const { mesh } = piece('Bola 1', 3)
  const header = new TextEncoder().encode(
    JSON.stringify({ magic: 'ESCULTURA', version: 1, vertices: mesh.mask.length, triangles: mesh.index.length / 3 }).padEnd(256),
  )
  const stream = new Blob([header, mesh.positions, mesh.index, mesh.mask]).stream().pipeThrough(new CompressionStream('gzip'))
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer())
  assert.deepEqual(await unpackProject(bytes), { pieces: [{ name: 'Bola 1', mesh }], color: undefined })
})

test('arquivo errado ou cortado dá erro claro', async () => {
  const good = await packProject({ pieces: [piece('Bola 1', 3)] })
  await assert.rejects(unpackProject(new Uint8Array([1, 2, 3])), /não é um projeto/)
  await assert.rejects(unpackProject(good.slice(0, good.length / 2)), /não é um projeto/)
  const bad = piece('Bola 1', 3)
  bad.mesh.index[0] = 999999
  await assert.rejects(unpackProject(await packProject({ pieces: [bad] })), /não é um projeto/)
})
