import assert from 'node:assert/strict'
import test from 'node:test'
import { packProject, unpackProject } from '../src/project.js'
import { buildSphere } from '../src/sculpt.js'

const mesh = () => {
  const s = buildSphere(3)
  return { ...s, mask: new Float32Array(s.positions.length / 3).fill(0.25) }
}

test('salvar e abrir devolve o mesmo modelo', async () => {
  const m = mesh()
  assert.deepEqual(await unpackProject(await packProject(m)), m)
})

test('arquivo errado ou cortado dá erro claro', async () => {
  const good = await packProject(mesh())
  await assert.rejects(unpackProject(new Uint8Array([1, 2, 3])), /não é um projeto/)
  await assert.rejects(unpackProject(good.slice(0, good.length / 2)), /não é um projeto/)
  const bad = mesh()
  bad.index[0] = 999999
  await assert.rejects(unpackProject(await packProject(bad)), /não é um projeto/)
})
