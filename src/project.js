// Arquivo do projeto: cabeçalho pequeno + dados da malha, comprimidos.
const MAGIC = 'ESCULTURA'
const VERSION = 1

const pipe = async (bytes, stream) =>
  new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer())

export async function packProject({ positions, index, mask }) {
  const header = new TextEncoder().encode(
    JSON.stringify({ magic: MAGIC, version: VERSION, vertices: mask.length, triangles: index.length / 3 }).padEnd(256),
  )
  const parts = [header, positions, index, mask]
  const raw = new Uint8Array(await new Blob(parts).arrayBuffer())
  return pipe(raw, new CompressionStream('gzip'))
}

export async function unpackProject(bytes) {
  const invalid = () => new Error('Este arquivo não é um projeto válido ou está corrompido.')
  let raw, header
  try {
    raw = await pipe(bytes, new DecompressionStream('gzip'))
    header = JSON.parse(new TextDecoder().decode(raw.subarray(0, 256)))
  } catch {
    throw invalid()
  }
  if (header.magic !== MAGIC) throw invalid()
  if (header.version > VERSION) throw new Error('Este projeto foi salvo numa versão mais nova do app.')
  const { vertices: v, triangles: t } = header
  if (!(v > 3) || !(t > 3) || raw.byteLength !== 256 + v * 12 + t * 12 + v * 4) throw invalid()
  const positions = new Float32Array(raw.buffer, 256, v * 3).slice()
  const index = new Uint32Array(raw.buffer, 256 + v * 12, t * 3).slice()
  const mask = new Float32Array(raw.buffer, 256 + v * 12 + t * 12, v).slice()
  if (!positions.every(Number.isFinite) || !mask.every(Number.isFinite) || index.some((i) => i >= v)) throw invalid()
  return { positions, index, mask }
}
