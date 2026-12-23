// Arquivo do projeto, comprimido: cabeçalho (256 bytes) + lista de peças + dados das malhas.
import { FUR } from './remesh.js'

const MAGIC = 'ESCULTURA'
const VERSION = 4 // 1: uma peça; 2: várias peças; 3: camadas; 4: pelo, pintura e cabeças
const HEADER = 256

const pipe = async (bytes, stream) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer())

/** pieces: [{ name, mesh: { positions, index, mask } }]; color: '#rrggbb'; fur: ajustes do pelo */
export async function packProject({ pieces, color, fur }) {
  const encode = (value) => new TextEncoder().encode(JSON.stringify(value))
  const list = encode(pieces.map(({ name, mesh }) => ({
    name,
    vertices: mesh.mask.length,
    triangles: mesh.index.length / 3,
    layers: (mesh.layers ?? []).map(({ name, weight, visible }) => ({ name, weight, visible })),
    active: mesh.active ?? -1,
    fur: !!mesh.fur,
    head: mesh.head ?? undefined,
    grain: mesh.grain,
  })))
  const listBytes = Math.ceil(list.length / 4) * 4 // os números da malha precisam começar em múltiplo de 4
  const start = new Uint8Array(HEADER + listBytes).fill(32)
  start.set(encode({ magic: MAGIC, version: VERSION, list: listBytes, color, fur }))
  start.set(list, HEADER)
  const parts = [start]
  for (const { mesh } of pieces) parts.push(mesh.positions, mesh.index, mesh.mask, ...(mesh.layers ?? []).map((l) => l.data), ...(mesh.fur ? [mesh.fur] : []))
  return pipe(new Uint8Array(await new Blob(parts).arrayBuffer()), new CompressionStream('gzip'))
}

export async function unpackProject(bytes) {
  const invalid = () => new Error('Este arquivo não é um projeto válido ou está corrompido.')
  const decode = (raw, from, size) => JSON.parse(new TextDecoder().decode(raw.subarray(from, from + size)))
  let raw, header, list
  let offset = HEADER
  try {
    raw = await pipe(bytes, new DecompressionStream('gzip'))
    header = decode(raw, 0, HEADER)
    if (header.version === 1) list = [{ name: 'Bola 1', vertices: header.vertices, triangles: header.triangles }]
    else if (header.version <= VERSION) {
      list = decode(raw, HEADER, header.list)
      offset += header.list
    }
  } catch {
    throw invalid()
  }
  if (header.magic !== MAGIC) throw invalid()
  if (header.version > VERSION) throw new Error('Este projeto foi salvo numa versão mais nova do app.')
  if (!Array.isArray(list)) throw invalid()
  const size = list.reduce((n, p) => n + p.vertices * (16 + 12 * (p.layers?.length ?? 0) + (p.fur ? FUR * 4 : 0)) + p.triangles * 12, offset)
  if (raw.byteLength !== size) throw invalid()

  const take = (Type, length) => {
    const out = new Type(raw.buffer, offset, length).slice()
    offset += length * 4
    return out
  }
  const pieces = list.map(({ name, vertices, triangles, layers = [], active = -1, fur, head, grain }) => {
    if (!(vertices > 3) || !(triangles > 3)) throw invalid()
    const mesh = { positions: take(Float32Array, vertices * 3), index: take(Uint32Array, triangles * 3), mask: take(Float32Array, vertices) }
    if (!mesh.positions.every(Number.isFinite) || !mesh.mask.every(Number.isFinite) || mesh.index.some((i) => i >= vertices)) throw invalid()
    mesh.layers = layers.map((l) => ({
      name: String(l.name).slice(0, 60),
      weight: Math.min(1, Math.max(0, Number(l.weight) || 0)),
      visible: !!l.visible,
      data: take(Float32Array, vertices * 3),
    }))
    if (mesh.layers.some((l) => !l.data.every(Number.isFinite))) throw invalid()
    if (fur) mesh.fur = take(Float32Array, vertices * FUR)
    if (mesh.fur && !mesh.fur.every(Number.isFinite)) throw invalid()
    const numbers = (a, n) => Array.isArray(a) && a.length === n && a.every(Number.isFinite)
    if (head && numbers(head.eyes, 3) && numbers(head.matrix, 16)) mesh.head = { eyes: head.eyes, matrix: head.matrix, worn: !!head.worn }
    if (Number.isFinite(grain) && grain > 0) mesh.grain = grain
    mesh.active = Number.isInteger(active) && active >= -1 && active < layers.length ? active : -1
    return { name: String(name).slice(0, 60), mesh }
  })
  return { pieces, color: header.color, fur: header.fur }
}
