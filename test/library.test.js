import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const { Library, cleanName } = createRequire(import.meta.url)('../electron/library.cjs')
const bytes = new Uint8Array([1, 2, 3])
async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'brendir-'))
  t.after(() => fs.rm(root, { recursive: true }))
  return { root, library: new Library(path.join(root, 'Brendir'), path.join(root, 'mini')) }
}

test('salva, lista, renomeia e guarda a miniatura', async (t) => {
  const { library } = await setup(t)
  assert.deepEqual(await library.list(), [])
  assert.equal(await library.nextName(), 'Projeto 1')
  await library.write('Projeto 1', bytes, new Uint8Array([9]))
  assert.equal(await library.nextName(), 'Projeto 2')
  assert.equal(await library.rename('Projeto 1', 'Raposa: "Léo"?'), 'Raposa Léo')
  const [item] = await library.list()
  assert.equal(item.name, 'Raposa Léo')
  assert.match(item.thumb, /^data:image\/webp/)
  assert.deepEqual(await library.read('Raposa Léo'), bytes)
})

test('renomear nunca passa por cima de outro projeto', async (t) => {
  const { library } = await setup(t)
  await library.write('A', bytes)
  await library.write('B', new Uint8Array([7]))
  assert.equal(await library.rename('B', 'a'), 'a 2')
  assert.deepEqual(await library.read('A'), bytes)
  assert.equal(await library.rename('A', '   '), 'A')
})

test('trazer arquivo de fora copia e mantém o original', async (t) => {
  const { root, library } = await setup(t)
  const outside = path.join(root, 'A.escultura')
  await fs.writeFile(outside, bytes)
  await library.write('A', new Uint8Array([7]))
  assert.equal(await library.bring(outside), 'A 2')
  assert.deepEqual(await library.read('A 2'), bytes)
  await fs.access(outside)
})

test('nome não escapa da pasta e respeita o Windows', async (t) => {
  const { library } = await setup(t)
  for (const bad of ['../x', '..', 'a/b', 'a\\b', '', null]) assert.throws(() => library.file(bad))
  assert.equal(cleanName('CON'), 'CON_')
  assert.equal(cleanName('fim... '), 'fim')
  assert.equal(cleanName('../../x'), 'x')
})
