// Os projetos ficam numa pasta em Documentos, fora do app: atualizar ou reinstalar não mexe neles.
const fs = require('node:fs/promises')
const path = require('node:path')

const EXTENSION = '.escultura'

/** Tira do nome o que o Windows não aceita em arquivos. */
function cleanName(text) {
  const name = String(text).normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).replace(/^[. ]+|[. ]+$/g, '')
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? `${name}_` : name
}

/** Grava ao lado e troca no fim: se faltar luz no meio, o arquivo antigo continua inteiro. */
async function writeSafely(file, bytes) {
  const temporary = `${file}.tmp`
  await fs.writeFile(temporary, bytes)
  await fs.rename(temporary, file)
}

class Library {
  /** folder: projetos; thumbs: miniaturas, que podem ser refeitas se sumirem. */
  constructor(folder, thumbs) {
    this.folder = folder
    this.thumbs = thumbs
  }

  async prepare() {
    await fs.mkdir(this.folder, { recursive: true })
    await fs.mkdir(this.thumbs, { recursive: true })
  }

  /** Só aceita nomes de projetos desta pasta, nunca um caminho. */
  file(name) {
    if (typeof name !== 'string' || !name || name !== path.basename(name) || /[/\\]/.test(name) || name.startsWith('.')) throw new Error('Nome inválido')
    return path.join(this.folder, name + EXTENSION)
  }

  #thumb(name) {
    return path.join(this.thumbs, `${encodeURIComponent(name)}.webp`)
  }

  async #names() {
    const files = await fs.readdir(this.folder)
    return files.filter((f) => f.endsWith(EXTENSION) && !f.startsWith('.')).map((f) => f.slice(0, -EXTENSION.length))
  }

  /** Mais recentes primeiro. */
  async list() {
    await this.prepare()
    const items = await Promise.all((await this.#names()).map(async (name) => {
      const { mtimeMs } = await fs.stat(this.file(name))
      const image = await fs.readFile(this.#thumb(name)).catch(() => null)
      return { name, modified: mtimeMs, thumb: image && `data:image/webp;base64,${image.toString('base64')}` }
    }))
    return items.sort((a, b) => b.modified - a.modified)
  }

  /** "Raposa", ou "Raposa 2" se já existir. O Windows não diferencia maiúsculas. */
  async freeName(wanted) {
    await this.prepare()
    const used = new Set((await this.#names()).map((n) => n.toLowerCase()))
    const base = cleanName(wanted) || 'Projeto'
    let name = base
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}`
    return name
  }

  async nextName() {
    await this.prepare()
    const used = new Set((await this.#names()).map((n) => n.toLowerCase()))
    let n = 1
    while (used.has(`projeto ${n}`)) n++
    return `Projeto ${n}`
  }

  async read(name) {
    return new Uint8Array(await fs.readFile(this.file(name)))
  }

  async write(name, bytes, thumb) {
    await this.prepare()
    await writeSafely(this.file(name), bytes)
    // Sem miniatura o projeto continua bom, então um erro aqui não impede de salvar.
    if (thumb) await fs.writeFile(this.#thumb(name), thumb).catch(() => {})
  }

  async rename(name, wanted) {
    const clean = cleanName(wanted)
    if (!clean || clean === name) return name
    const next = clean.toLowerCase() === name.toLowerCase() ? clean : await this.freeName(clean)
    await fs.rename(this.file(name), this.file(next))
    await fs.rename(this.#thumb(name), this.#thumb(next)).catch(() => {})
    return next
  }

  /** Copia pra cá um arquivo de outro lugar. O original fica onde está. */
  async bring(file) {
    if (path.dirname(path.resolve(file)) === path.resolve(this.folder)) return path.basename(file, EXTENSION)
    const name = await this.freeName(path.basename(file, EXTENSION))
    await fs.copyFile(file, this.file(name))
    return name
  }

  forgetThumb(name) {
    return fs.rm(this.#thumb(name), { force: true })
  }
}

module.exports = { Library, cleanName, writeSafely }
