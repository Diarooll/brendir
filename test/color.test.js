import assert from 'node:assert/strict'
import test from 'node:test'
import { isColor, join, pureHue, split } from '../src/color.js'

test('separar e juntar a cor devolve a mesma cor', () => {
  for (const c of ['#ffffff', '#000000', '#c9b8a8', '#ff0000', '#00ff00', '#0000ff', '#7f9fc4', '#8fae86', '#123456', '#d99aa5'])
    assert.equal(join(split(c)), c)
})

test('o anel passa pelas cores certas', () => {
  assert.deepEqual([0, 1 / 3, 2 / 3].map((h) => pureHue(h).map(Math.round)), [[1, 0, 0], [0, 1, 0], [0, 0, 1]])
})

test('só aceita cor válida vinda de um arquivo', () => {
  assert.ok(isColor('#c9b8a8'))
  for (const bad of [undefined, null, 'red', '#fff', '#zzzzzz', 5]) assert.ok(!isColor(bad))
})
