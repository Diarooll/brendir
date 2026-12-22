// Arquivo do projeto, comprimido: cabeçalho (256 bytes) + lista de peças + dados das malhas.
const MAGIC = 'ESCULTURA'
const VERSION = 2
const HEADER = 256

const pipe = async (bytes, stream) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer())

/** pieces: [{ name, mesh: { positions, index, mask } }] */
export async function packProject(pieces) {
  const encode = (value) => new TextEncoder().encode(JSON.stringify(value))
  const list = encode(pieces.map(({ name, mesh }) => ({ name, vertices: mesh.mask.length, triangles: mesh.index.length / 3 })))
  const listBytes = Math.ceil(list.length / 4) * 4 // os números da malha precisam começar em múltiplo de 4
  const start = new Uint8Array(HEADER + listBytes).fill(32)
  start.set(encode({ magic: MAGIC, version: VERSION, list: listBytes }))
  start.set(list, HEADER)
  const parts = [start]
  for (const { mesh } of pieces) parts.push(mesh.positions, mesh.index, mesh.mask)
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
    else if (header.version === VERSION) {
      list = decode(raw, HEADER, header.list)
      offset += header.list
    }
  } catch {
    throw invalid()
  }
  if (header.magic !== MAGIC) throw invalid()
  if (header.version > VERSION) throw new Error('Este projeto foi salvo numa versão mais nova do app.')
  if (!Array.isArray(list) || !list.length) throw invalid()
  const size = list.reduce((n, p) => n + p.vertices * 16 + p.triangles * 12, offset)
  if (raw.byteLength !== size) throw invalid()

  const take = (Type, length) => {
    const out = new Type(raw.buffer, offset, length).slice()
    offset += length * 4
    return out
  }
  return list.map(({ name, vertices, triangles }) => {
    if (!(vertices > 3) || !(triangles > 3)) throw invalid()
    const mesh = { positions: take(Float32Array, vertices * 3), index: take(Uint32Array, triangles * 3), mask: take(Float32Array, vertices) }
    if (!mesh.positions.every(Number.isFinite) || !mesh.mask.every(Number.isFinite) || mesh.index.some((i) => i >= vertices)) throw invalid()
    return { name: String(name).slice(0, 60), mesh }
  })
}
