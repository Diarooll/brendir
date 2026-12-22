// O modelo é uma lista de peças. Aqui ficam a seleção e o histórico geral.
import { SculptMesh } from './sculpt.js'

const MAX_UNDO = 60

export class Model {
  constructor(pieces) {
    this.undoStack = []
    this.redoStack = []
    this.pieces = pieces.map(({ name, mesh }) => ({ name, sculpt: new SculptMesh(mesh) }))
    this.selected = this.pieces[0] ?? null // null: não há nenhuma peça
  }

  get meshes() {
    return this.pieces.map((p) => p.sculpt.data)
  }

  /** Ex.: "Bola 2", se já existir uma "Bola 1". */
  nextName(base) {
    const used = new Set(this.pieces.map((p) => p.name))
    let n = 1
    while (used.has(`${base} ${n}`)) n++
    return `${base} ${n}`
  }

  /** Avisar depois de mudar uma peça, pra entrar no histórico geral. */
  changed(piece) {
    this.#remember({ piece })
  }

  #setList(pieces, selected) {
    this.#remember({ list: this.pieces, selected: this.selected })
    this.pieces = pieces
    this.selected = selected
  }

  add(base, mesh) {
    const piece = { name: this.nextName(base), sculpt: new SculptMesh(mesh) }
    this.#setList([...this.pieces, piece], piece)
    return piece
  }

  rename(piece, name) {
    const clean = name.trim().slice(0, 40)
    if (!clean || clean === piece.name) return false
    this.#remember({ renamed: piece, name: piece.name })
    piece.name = clean
    return true
  }

  remove(piece) {
    const at = this.pieces.indexOf(piece)
    if (at < 0) return false
    const rest = this.pieces.filter((p) => p !== piece)
    this.#setList(rest, rest[Math.max(0, at - 1)] ?? null)
    return true
  }

  /** meshes: uma por peça; undefined mantém a peça como está, null tira. Tudo num passo só do desfazer. */
  swapAll(meshes) {
    const next = new Map(this.pieces.map((piece, i) => [piece, meshes[i] === undefined ? piece : meshes[i] && { name: piece.name, sculpt: new SculptMesh(meshes[i]) }]))
    const rest = [...next.values()].filter(Boolean)
    this.#setList(rest, next.get(this.selected) || rest[0] || null)
  }

  /** Troca todas as peças por uma só. */
  replaceAll(name, mesh) {
    const piece = { name, sculpt: new SculptMesh(mesh) }
    this.#setList([piece], piece)
  }

  #remember(entry) {
    this.undoStack.push(entry)
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift()
    this.redoStack.length = 0
  }

  undo() {
    return this.#step(this.undoStack, this.redoStack, 'undo')
  }

  redo() {
    return this.#step(this.redoStack, this.undoStack, 'redo')
  }

  #step(from, to, action) {
    if (!from.length || this.pieces.some((p) => p.sculpt.stroke)) return false
    const entry = from.pop()
    if (entry.renamed) {
      to.push({ renamed: entry.renamed, name: entry.renamed.name })
      entry.renamed.name = entry.name
    } else if (entry.piece) {
      entry.piece.sculpt[action]()
      this.selected = entry.piece
      to.push(entry)
    } else {
      to.push({ list: this.pieces, selected: this.selected })
      this.pieces = entry.list
      this.selected = entry.selected
    }
    return true
  }
}
