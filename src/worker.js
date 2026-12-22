// Trabalho pesado fora da tela, pra ela não travar.
import { buildHead } from './heads.js'
import { wearable } from './hollow.js'
import { remesh } from './remesh.js'
import { buildShape, fuse, inspect, toSTL } from './shapes.js'

const PRINT_VERTICES = 350000

const jobs = {
  shape: ({ kind }) => buildShape(kind),
  head: ({ id, fur, mask }) => {
    const head = buildHead(id, fur)
    return mask ? wearable(head) : head
  },
  wearable: ({ mesh }) => wearable(mesh),
  remesh: ({ mesh, vertices }) => remesh(mesh, vertices),
  fuse: ({ meshes, vertices }) => fuse(meshes, vertices),
  // Funde sempre, mesmo com uma peça só: garante um sólido fechado, sem partes cruzadas.
  print: ({ meshes, height }) => {
    const solid = fuse(meshes, PRINT_VERTICES)
    return { ...inspect(solid), stl: toSTL(solid, height) }
  },
}

self.onmessage = ({ data }) => {
  try {
    self.postMessage({ result: jobs[data.job](data) })
  } catch (error) {
    self.postMessage({ error: String(error) })
  }
}
