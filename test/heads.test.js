import assert from 'node:assert/strict'
import test from 'node:test'
import { HEADS } from '../src/heads.js'

test('três ou mais modelos de cada animal', () => {
  const groups = {}
  for (const h of Object.values(HEADS)) groups[h.group] = (groups[h.group] ?? 0) + 1
  assert.equal(Object.keys(groups).length, 8)
  assert.ok(Object.values(groups).every((n) => n >= 3))
})
