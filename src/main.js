import '@fontsource-variable/nunito'
import './style.css'
import * as THREE from 'three'
import { TransformControls } from 'three/addons/controls/TransformControls.js'
import { acceleratedRaycast } from 'three-mesh-bvh'
import { FreeCamera } from './camera.js'
import { createColorPicker, isColor } from './color.js'
import { createCompass } from './compass.js'
import { Model } from './model.js'
import { BrushPreview } from './preview.js'
import { packProject, unpackProject } from './project.js'
import { buildSphere, oppositeOf } from './sculpt.js'
import { bounds, mirrorMesh, SHAPES } from './shapes.js'
import HeavyWorker from './worker.js?worker&inline'

const $ = (id) => document.getElementById(id)
const canvas = $('stage')

// ---------- cena ----------
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
const scene = new THREE.Scene()
scene.background = new THREE.Color('#26272b')
const view = new FreeCamera(canvas)
const { camera } = view
scene.add(camera)

// As luzes andam junto com a câmera: o relevo aparece de qualquer ângulo.
const light = (color, power, x, y, z) => {
  const l = new THREE.DirectionalLight(color, power)
  l.position.set(x, y, z)
  camera.add(l, l.target)
}
light('#fff1e2', 2.0, -3, 3.5, 2)
light('#b9c4dc', 1.3, 4, -0.5, 2.5)
scene.add(new THREE.HemisphereLight('#d9dce6', '#6a625e', 1.0))

// ---------- peças ----------
const newBall = () => {
  const ball = buildSphere(7)
  return [{ name: 'Bola 1', mesh: { ...ball, mask: new Float32Array(ball.positions.length / 3) } }]
}
const DEFAULT_CLAY = '#c9b8a8'
let clay = localStorage.getItem('clay')
if (!isColor(clay)) clay = DEFAULT_CLAY
let model = new Model(newBall())
const visuals = new Map() // peça -> objeto na cena

/** Deixa a cena igual à lista de peças. A peça escolhida fica mais clara. */
function syncScene() {
  for (const [piece, mesh] of visuals)
    if (!model.pieces.includes(piece)) {
      scene.remove(mesh)
      mesh.material.dispose()
      visuals.delete(piece)
    }
  for (const piece of model.pieces) {
    let mesh = visuals.get(piece)
    if (!mesh) {
      mesh = new THREE.Mesh(piece.sculpt.geometry, new THREE.MeshStandardMaterial({ roughness: 0.72, vertexColors: true }))
      mesh.raycast = acceleratedRaycast
      mesh.frustumCulled = false
      mesh.matrixAutoUpdate = false
      mesh.userData.piece = piece
      visuals.set(piece, mesh)
      scene.add(mesh)
    }
    mesh.material.color.set(clay).multiplyScalar(piece === model.selected ? 1 : 0.5)
  }
}
syncScene()

const ring = new THREE.LineLoop(
  new THREE.BufferGeometry().setFromPoints(
    Array.from({ length: 64 }, (_, i) => {
      const a = (i / 64) * Math.PI * 2
      return new THREE.Vector3(Math.cos(a), Math.sin(a), 0)
    }),
  ),
  new THREE.LineBasicMaterial({ color: '#ffd9bd', depthTest: false, transparent: true, opacity: 0.9 }),
)
ring.renderOrder = 2
ring.visible = false
scene.add(ring)

// ---------- estado ----------
const HINTS = {
  pull: 'Puxar: passe a caneta pra levantar a massa.',
  push: 'Empurrar: passe a caneta pra afundar.',
  smooth: 'Alisar: passe por cima pra tirar as marcas.',
  grab: 'Agarrar: segure e arraste pra esticar a forma. Bom pra focinho e orelha.',
  inflate: 'Inflar: engorda a área. Bom pra bochecha e patinha.',
  clay: 'Argila: constrói volume em camadas.',
  crease: 'Vincar: risca uma linha funda. Bom pra boca, pálpebra e dedos.',
  flatten: 'Achatar: deixa a área plana.',
  mask: 'Máscara: pinte o que você quer proteger dos outros pincéis.',
  place: 'Posicionar: toque numa peça e arraste as setas.',
}
const SIMPLE = ['pull', 'push', 'smooth', 'grab', 'inflate', 'place']
const DETAIL = { low: 50000, medium: 150000, high: 350000 }
const state = { brush: 'pull', size: 60, strength: 50, symmetry: true, mode: 'simple', detail: 'medium', maskErase: false }
let stroke = null // { id, piece, brush, x, y, pressure, grab? }
let hover = null
let pen = null
let busy = false
let unsaved = false
let sizing = false // mexendo no tamanho: mostra o círculo no meio da tela
let stretched = null // peça que precisa ter a malha refeita

// ---------- escultura ----------
const raycaster = new THREE.Raycaster()
raycaster.firstHitOnly = true
const ndc = new THREE.Vector2()

function aim(x, y) {
  const r = canvas.getBoundingClientRect()
  ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1)
  raycaster.setFromCamera(ndc, camera)
}
function pick(x, y) {
  aim(x, y)
  // Durante um traço só vale a peça onde ele começou.
  return raycaster.intersectObjects(stroke ? [visuals.get(stroke.piece)] : [...visuals.values()])[0] ?? null
}
const depthOf = (point) => -point.clone().applyMatrix4(camera.matrixWorldInverse).z
/** Tamanho do pincel na tela (px) convertido pro tamanho no modelo. */
const worldRadius = (point) => state.size * view.pixelSize(depthOf(point))
const target = (hit) => ({
  center: hit.point,
  normal: hit.face.normal,
  radius: worldRadius(hit.point),
  symmetry: state.symmetry,
})

// O mouse não tem pressão, então usa um valor fixo no meio.
const pressureOf = (e) => (e.pointerType === 'pen' ? e.pressure : 0.5)

function dabStrength(brush, pressure) {
  const force = (state.strength / 50) * Math.pow(pressure, 1.4)
  return ['smooth', 'mask', 'unmask'].includes(brush) ? Math.min(1, force * 2.2) : force * 1.6
}
function dabAt(x, y, pressure) {
  const hit = pick(x, y)
  if (!hit) return
  stroke.piece.sculpt.dab(stroke.brush, target(hit), dabStrength(stroke.brush, pressure))
}

function brushFor(e) {
  let brush = state.brush === 'mask' && state.maskErase ? 'unmask' : state.brush
  if (e.altKey || e.button === 5) brush = oppositeOf(brush) // Alt ou borracha da caneta
  return brush
}

function startStroke(e, hit) {
  const { piece } = hit.object.userData
  select(piece)
  const { sculpt } = piece
  if (!sculpt.canSculpt && state.brush !== 'mask') {
    toast('Essa camada está escondida ou fraca demais. Mostre a camada pra esculpir nela.')
    return
  }
  stroke = { id: e.pointerId, piece, brush: brushFor(e), x: e.clientX, y: e.clientY, pressure: pressureOf(e) }
  sculpt.beginStroke()
  if (stroke.brush === 'grab') {
    sculpt.beginGrab(target(hit))
    const facing = camera.getWorldDirection(new THREE.Vector3())
    stroke.grab = { start: hit.point.clone(), plane: new THREE.Plane().setFromNormalAndCoplanarPoint(facing, hit.point) }
  } else dabAt(stroke.x, stroke.y, stroke.pressure)
}

function continueStroke(e) {
  const x1 = e.clientX, y1 = e.clientY, p1 = pressureOf(e)
  const step = Math.max(2, state.size * 0.22)
  let distance = Math.hypot(x1 - stroke.x, y1 - stroke.y)
  while (distance >= step) {
    const t = step / distance
    stroke.x += (x1 - stroke.x) * t
    stroke.y += (y1 - stroke.y) * t
    stroke.pressure += (p1 - stroke.pressure) * t
    dabAt(stroke.x, stroke.y, stroke.pressure)
    distance = Math.hypot(x1 - stroke.x, y1 - stroke.y)
  }
}

function dragGrab(e) {
  aim(e.clientX, e.clientY)
  const { start, plane } = stroke.grab
  const point = raycaster.ray.intersectPlane(plane, new THREE.Vector3())
  if (point) stroke.piece.sculpt.moveGrab(point.sub(start))
}

function finishStroke() {
  const { piece } = stroke
  stroke = null
  const result = piece.sculpt.endStroke()
  if (result.changed) {
    model.changed(piece)
    afterChange()
  }
  if (result.stretched) setStretched(piece)
}

function afterChange() {
  setUnsaved(true)
  refresh()
}
/** Atualiza tudo o que depende da lista de peças. */
function refresh() {
  syncScene()
  refreshHistory()
  refreshPieces()
  refreshLayers()
  showHint()
  attachGizmo()
}
/** Volta a câmera pra frente, mostrando o modelo inteiro. */
function frame(side) {
  const { min, max } = bounds(model.meshes)
  const box = new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max))
  view.reset(box.getCenter(new THREE.Vector3()), Math.max(...box.getSize(new THREE.Vector3()).toArray()) / 2, side)
}
function select(piece) {
  if (piece === model.selected) return
  model.selected = piece
  refresh()
}

// ---------- posicionar peças ----------
const gizmo = new TransformControls(camera, canvas)
const handle = new THREE.Object3D() // fica no centro da peça escolhida
const handleStart = new THREE.Matrix4()
gizmo.setSize(1.1)
gizmo.setColors('#e8907f', '#a5c78a', '#8fb0dc', '#ffd9bd')
scene.add(handle, gizmo.getHelper())

function attachGizmo() {
  if (state.brush !== 'place') return gizmo.detach()
  model.selected.sculpt.bvh.getBoundingBox(new THREE.Box3()).getCenter(handle.position)
  handle.quaternion.identity()
  handle.scale.setScalar(1)
  handle.updateMatrixWorld()
  handleStart.copy(handle.matrixWorld).invert()
  gizmo.attach(handle)
}
gizmo.addEventListener('objectChange', () => {
  // Não deixa a peça sumir nem virar do avesso.
  handle.scale.clampScalar(0.08, 12)
  handle.updateMatrixWorld()
  const mesh = visuals.get(model.selected)
  mesh.matrix.multiplyMatrices(handle.matrixWorld, handleStart)
  mesh.matrixWorldNeedsUpdate = true
})
gizmo.addEventListener('mouseUp', () => {
  const piece = model.selected
  const mesh = visuals.get(piece)
  if (mesh.matrix.equals(new THREE.Matrix4())) return
  piece.sculpt.transform(mesh.matrix)
  mesh.matrix.identity()
  mesh.matrixWorldNeedsUpdate = true
  model.changed(piece)
  afterChange()
})
function setGizmoMode(mode) {
  gizmo.setMode(mode)
  for (const b of document.querySelectorAll('[data-gizmo]')) b.setAttribute('aria-pressed', b.dataset.gizmo === mode)
}

// ---------- toques: esculpir no modelo, mexer a câmera fora dele ----------
const fingers = new Map()
let drag = null // { id, action, x, y }

function moveCamera(e) {
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y
  drag.x = e.clientX
  drag.y = e.clientY
  view[drag.action](dx, dy)
}

canvas.addEventListener('pointerdown', (e) => {
  readPen(e)
  if (stroke || busy || gizmo.dragging) return
  canvas.setPointerCapture(e.pointerId)
  if (e.pointerType === 'touch') {
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    view.hold()
    return
  }
  if (drag) return
  const sculpting = (e.button === 0 || e.button === 5) && !e.shiftKey && !e.ctrlKey && !e.metaKey
  const hit = sculpting && pick(e.clientX, e.clientY)
  if (hit && state.brush === 'place') select(hit.object.userData.piece)
  if (hit && state.brush !== 'place') startStroke(e, hit)
  else {
    // Gira em volta do ponto tocado: de perto, o detalhe não foge da tela.
    view.hold(pick(e.clientX, e.clientY)?.point)
    drag = { id: e.pointerId, action: e.button === 1 || e.shiftKey ? 'pan' : 'rotate', x: e.clientX, y: e.clientY }
  }
})

canvas.addEventListener('pointermove', (e) => {
  readPen(e)
  if (e.pointerType === 'touch') return moveFinger(e)
  hover = { x: e.clientX, y: e.clientY }
  if (gizmo.dragging) return
  if (drag?.id === e.pointerId) return moveCamera(e)
  if (stroke?.id !== e.pointerId) return
  if (stroke.grab) return dragGrab(e)
  // A caneta manda mais pontos do que a tela mostra; usar todos deixa o traço liso.
  const points = e.getCoalescedEvents?.() ?? []
  for (const point of points.length ? points : [e]) continueStroke(point)
})

// Um dedo gira; dois dedos movem e aproximam.
function moveFinger(e) {
  const finger = fingers.get(e.pointerId)
  if (!finger || gizmo.dragging) return
  const dx = e.clientX - finger.x, dy = e.clientY - finger.y
  const other = [...fingers].find(([id]) => id !== e.pointerId)?.[1]
  if (!other) view.rotate(dx, dy)
  else {
    const before = Math.hypot(finger.x - other.x, finger.y - other.y)
    const after = Math.hypot(e.clientX - other.x, e.clientY - other.y)
    view.pan(dx / 2, dy / 2)
    if (before > 1 && after > 1) view.zoom(before / after)
  }
  finger.x = e.clientX
  finger.y = e.clientY
}

function release(e) {
  fingers.delete(e.pointerId)
  if (drag?.id === e.pointerId) drag = null
  if (stroke?.id === e.pointerId) finishStroke()
}
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, release)
canvas.addEventListener('pointerleave', () => (hover = null))
canvas.addEventListener('wheel', (e) => {
  e.preventDefault()
  if (!stroke) view.zoom(Math.exp(THREE.MathUtils.clamp(e.deltaY, -120, 120) * 0.0016), e.clientX, e.clientY)
}, { passive: false })

// Teclado: W e S aproximam e afastam, A e D vão pros lados, Q e E descem e sobem.
const WALK = { KeyW: [0, 0, 1], KeyS: [0, 0, -1], KeyA: [-1, 0, 0], KeyD: [1, 0, 0], KeyQ: [0, -1, 0], KeyE: [0, 1, 0] }
const held = new Set()
addEventListener('keydown', (e) => {
  if (!WALK[e.code] || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]') || e.target.matches('select')) return
  held.add(e.code)
})
addEventListener('keyup', (e) => held.delete(e.code))
addEventListener('blur', () => held.clear())
function walk(seconds) {
  if (!held.size || stroke || gizmo.dragging) return
  const sum = [0, 0, 0]
  for (const code of held) WALK[code].forEach((n, i) => (sum[i] += n))
  view.walk(...sum, seconds)
}

// "Girar" e "Mover": segure o botão e arraste. Serve quando o modelo ocupa a tela toda.
for (const button of document.querySelectorAll('[data-camera]')) {
  button.addEventListener('pointerdown', (e) => {
    if (stroke || drag) return
    button.setPointerCapture(e.pointerId)
    view.hold()
    drag = { id: e.pointerId, action: button.dataset.camera, x: e.clientX, y: e.clientY }
  })
  button.addEventListener('pointermove', (e) => { if (drag?.id === e.pointerId) moveCamera(e) })
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(type, release)
}

// ---------- trabalho pesado ----------
const worker = new HeavyWorker()
/** Roda no segundo plano, com aviso na tela. Devolve null se der errado. */
async function run(text, job) {
  setBusy(text)
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => (data.error ? reject(new Error(data.error)) : resolve(data.result))
      worker.onerror = reject
      worker.postMessage(job)
    })
  } catch (error) {
    console.error(error)
    toast('Não deu certo dessa vez. Seu modelo continua igual.')
    return null
  } finally {
    setBusy(null)
  }
}
const detail = () => DETAIL[state.mode === 'simple' ? 'medium' : state.detail]
const idle = () => !busy && !stroke && !gizmo.dragging

/** Só a forma final, sem as camadas: é o que o trabalho pesado precisa. */
const shapeOf = ({ sculpt: { positions, index, mask } }) => ({ positions, index, mask })

async function remesh() {
  if (!idle()) return
  const piece = model.selected
  const mesh = await run('Refazendo a malha…', { job: 'remesh', mesh: shapeOf(piece), vertices: detail() })
  if (!mesh) return
  const hadLayers = piece.sculpt.layers.length > 0
  piece.sculpt.replace(mesh)
  model.changed(piece)
  setStretched(null)
  afterChange()
  toast(hadLayers ? 'Malha refeita. As camadas foram juntadas; dá pra desfazer.' : 'Malha refeita. Pode continuar esculpindo.')
}
/** A peça nova nasce na superfície, bem no meio da tela, pra ficar sempre à vista. */
function birthplace() {
  const r = canvas.getBoundingClientRect()
  const place = pick(r.left + r.width / 2, r.top + r.height / 2)?.point ?? view.target.clone()
  if (Math.abs(place.x) < 0.35) place.x = 0 // perto do meio, encaixa certinho no meio
  return place
}
async function addShape(kind) {
  if (!idle()) return
  const mesh = await run('Criando a peça…', { job: 'shape', kind })
  if (!mesh) return
  const place = birthplace()
  for (let i = 0; i < mesh.positions.length; i++) mesh.positions[i] += place.getComponent(i % 3)
  model.add(SHAPES[kind], mesh)
  afterChange()
  setBrush('place')
}
/** "Bola 2" -> "Bola" */
const baseName = (piece) => piece.name.replace(/ \d+$/, '')
function copyPiece(change) {
  if (!idle()) return
  const { sculpt } = model.selected
  model.add(baseName(model.selected), change(sculpt.data))
  afterChange()
}
const duplicate = () =>
  copyPiece(({ positions, index, mask }) => ({
    positions: positions.map((x, i) => (i % 3 === 0 ? x + 0.2 : x)),
    index: index.slice(),
    mask: mask.slice(),
  }))
function mirrorPiece() {
  const { min, max } = bounds([model.selected.sculpt.data])
  if (Math.abs(min[0] + max[0]) < (max[0] - min[0]) * 0.1) {
    toast('Essa peça está no meio. Leve pra um lado antes de espelhar.')
    return
  }
  copyPiece(mirrorMesh)
}
function removePiece() {
  if (idle() && model.remove(model.selected)) afterChange()
}
async function fuseAll() {
  if (!idle() || model.pieces.length < 2) return
  const mesh = await run('Fundindo as peças…', { job: 'fuse', meshes: model.pieces.map(shapeOf), vertices: detail() })
  if (!mesh) return
  model.replaceAll('Modelo 1', mesh)
  setStretched(null)
  afterChange()
  toast('Tudo virou uma peça só. Dá pra desfazer.')
}

// ---------- exportar pra impressora ----------
let printed = null // STL pronto, esperando confirmação
function showPrint() {
  printed = null
  const { min, max } = bounds(model.meshes)
  const height = Number($('height').value)
  const valid = height >= 5 && height <= 1000
  const mm = (k) => Math.round(((max[k] - min[k]) * height) / (max[1] - min[1]))
  $('print-size').textContent = valid
    ? `Vai sair com ${mm(0)} mm de largura, ${mm(1)} mm de altura e ${mm(2)} mm de profundidade.`
    : 'Escolha uma altura entre 5 e 1000 mm.'
  $('print-warning').hidden = true
  $('print-go').disabled = !valid
  $('print-go').textContent = 'Salvar STL'
}
function openPrint() {
  if (!idle()) return
  showPrint()
  $('print').showModal()
}
async function print() {
  if (busy) return
  if (!printed) {
    const result = await run('Preparando o STL…', { job: 'print', meshes: model.pieces.map(shapeOf), height: Number($('height').value) })
    if (!result) return $('print').close()
    printed = result.stl
    const problems = []
    if (result.parts > 1) problems.push(`O modelo tem ${result.parts} partes soltas. Encoste uma na outra pra sair tudo junto.`)
    if (!result.closed) problems.push('A malha ficou com um buraco. Tente refazer a malha antes de exportar.')
    if (problems.length) {
      $('print-warning').textContent = problems.join(' ')
      $('print-warning').hidden = false
      $('print-go').textContent = 'Salvar mesmo assim'
      return
    }
  }
  try {
    const name = await desktop.exportStl(printed)
    if (!name) return
    $('print').close()
    toast(`${name} pronto. Agora é só abrir no programa da impressora.`)
  } catch {
    $('print').close()
    toast('Não deu pra salvar. Tente outra pasta.')
  }
}
function setBusy(text) {
  busy = !!text
  gizmo.enabled = !busy
  document.body.toggleAttribute('data-busy', busy)
  $('busy').textContent = text ?? ''
}

// ---------- projeto ----------
const desktop = window.desktop // só existe dentro do app instalado
function setUnsaved(value) {
  unsaved = value
  desktop?.setUnsaved(value)
}
async function save() {
  if (!desktop || !idle()) return false
  setBusy('Salvando…')
  try {
    const bytes = await packProject({ color: clay, pieces: model.pieces.map(({ name, sculpt }) => ({ name, mesh: sculpt.data })) })
    const name = await desktop.save(bytes)
    if (!name) return false
    setUnsaved(false)
    toast(`Salvo em ${name}`)
    return true
  } catch {
    toast('Não deu pra salvar. Tente outra pasta.')
    return false
  } finally {
    setBusy(null)
  }
}
function show(pieces) {
  model = new Model(pieces)
  stretched = null
  if (state.brush === 'place') setBrush('pull')
  refresh()
  frame()
  setUnsaved(false)
}
async function open() {
  if (!desktop || !idle() || !(await mayDiscard())) return
  try {
    const file = await desktop.open()
    if (!file) return
    const { pieces, color } = await unpackProject(file.bytes)
    await desktop.accept()
    if (isColor(color)) {
      setClay(color)
      showColor(color)
    }
    show(pieces)
    toast(`${file.name} aberto`)
  } catch (error) {
    toast(error.message.startsWith('Este') ? error.message : 'Não deu pra abrir esse arquivo.')
  }
}
async function create() {
  if (!idle() || !(await mayDiscard())) return
  await desktop?.forget()
  show(newBall())
}
/** Pergunta antes de perder trabalho não salvo. */
async function mayDiscard() {
  if (!unsaved || !desktop) return true
  const answer = await desktop.confirm()
  return answer === 'discard' || (answer === 'save' && (await save()))
}
desktop?.onSaveAndClose(async () => {
  if (await save()) desktop.close()
})

// ---------- interface ----------
function setBrush(brush) {
  if (state.mode === 'simple' && !SIMPLE.includes(brush)) return
  state.brush = brush
  for (const b of document.querySelectorAll('[data-brush]')) b.setAttribute('aria-pressed', b.dataset.brush === brush)
  showHint()
  $('mask-tools').hidden = brush !== 'mask'
  $('place-tools').hidden = brush !== 'place'
  $('strength').disabled = brush === 'grab' || brush === 'place'
  $('size').disabled = brush === 'place'
  attachGizmo()
}
function showHint() {
  const needed = stretched === model.selected
  $('remesh').toggleAttribute('data-hint', needed)
  $('hint').textContent = needed
    ? 'A forma esticou bastante. Toque em "Refazer malha" pra recuperar o detalhe.'
    : HINTS[state.brush]
}
function setStretched(piece) {
  stretched = piece
  showHint()
}
/** Troca o nome ali mesmo na lista. Enter confirma, Esc cancela. */
function editName(row, name, label, rename) {
  const input = document.createElement('input')
  input.type = 'text'
  input.maxLength = 40
  input.value = name
  input.setAttribute('aria-label', label)
  let done = false
  const finish = (keep) => {
    if (done) return
    done = true
    if (keep && rename(input.value)) afterChange()
    else refresh()
  }
  input.onkeydown = (e) => {
    e.stopPropagation() // letras aqui são texto, não comandos
    if (e.key === 'Enter') finish(true)
    if (e.key === 'Escape') finish(false)
  }
  input.onblur = () => finish(true)
  row.replaceChildren(input)
  input.focus()
  input.select()
}
const PENCIL = '<svg viewBox="0 0 32 32"><path d="M6 26l1.5-6L21 6.5a3 3 0 0 1 4.5 4.5L12 24.5z" /></svg>'
const EYE = '<svg viewBox="0 0 32 32"><path d="M3 16c4-7 8-9 13-9s9 2 13 9c-4 7-8 9-13 9s-9-2-13-9z" /><circle cx="16" cy="16" r="4" /></svg>'
const EYE_CLOSED = '<svg viewBox="0 0 32 32"><path d="M3 13c4 6 8 8 13 8s9-2 13-8M8 19l-3 4m11-2v5m8-7 3 4" /></svg>'
function iconButton(className, icon, label, onclick) {
  const b = document.createElement('button')
  b.className = className
  b.innerHTML = icon
  b.title = label
  b.setAttribute('aria-label', label)
  b.onclick = () => idle() && onclick()
  return b
}
/** Linha de lista: tocar escolhe; a escolhida ganha o lápis de renomear. */
function listRow({ name, chosen, choose, label, rename }) {
  const row = document.createElement('div')
  const b = document.createElement('button')
  b.className = 'name'
  b.textContent = b.title = name
  b.setAttribute('aria-pressed', chosen)
  b.onclick = () => idle() && choose()
  row.append(b)
  if (chosen && rename) {
    const pencil = iconButton('pencil', PENCIL, `Renomear ${name}`, () => editName(row, name, label, rename))
    b.ondblclick = pencil.onclick
    row.append(pencil)
  }
  return row
}
function refreshPieces() {
  $('piece-list').replaceChildren(
    ...model.pieces.map((piece) =>
      listRow({
        name: piece.name,
        chosen: piece === model.selected,
        choose: () => select(piece),
        label: 'Nome da peça',
        rename: (name) => model.rename(piece, name),
      }),
    ),
  )
  const alone = model.pieces.length < 2
  $('fuse').disabled = alone
  $('piece-remove').disabled = alone
}
function setMode(mode) {
  state.mode = mode
  localStorage.setItem('mode', mode)
  document.body.dataset.mode = mode
  if (mode === 'simple') setTab('pieces')
  for (const b of document.querySelectorAll('[data-set-mode]')) b.setAttribute('aria-pressed', b.dataset.setMode === mode)
  setBrush(mode === 'simple' && !SIMPLE.includes(state.brush) ? 'pull' : state.brush)
}
function setSlider(key, value) {
  const input = $(key)
  input.value = value
  state[key] = Number(input.value)
  input.style.setProperty('--fill', `${((input.value - input.min) / (input.max - input.min)) * 100}%`)
}
function setSymmetry(on) {
  state.symmetry = on
  $('symmetry').setAttribute('aria-checked', on)
}
function setMaskErase(on) {
  state.maskErase = on
  $('mask-paint').setAttribute('aria-pressed', !on)
  $('mask-erase').setAttribute('aria-pressed', on)
}
function refreshHistory() {
  $('undo').disabled = !model.undoStack.length
  $('redo').disabled = !model.redoStack.length
}
function history(step) {
  if (!idle() || !model[step]()) return
  stretched = null
  afterChange()
}
function changeMask(fn) {
  if (!idle() || !model.selected.sculpt.changeMask(fn).changed) return
  model.changed(model.selected)
  afterChange()
}

// ---------- camadas da peça escolhida ----------
function layerChanged() {
  model.changed(model.selected)
  afterChange()
}
function refreshLayers() {
  const { sculpt } = model.selected
  const { layers, active } = sculpt
  const rows = layers.map((layer, i) => {
    const row = listRow({
      name: layer.name,
      chosen: i === active,
      choose: () => chooseLayer(i),
      label: 'Nome da camada',
      rename: (text) => {
        const name = text.trim()
        if (!name || name === layer.name) return false
        sculpt.changeLayer(i, { name })
        model.changed(model.selected)
        return true
      },
    })
    row.classList.toggle('off', !layer.visible)
    row.prepend(
      iconButton('eye', layer.visible ? EYE : EYE_CLOSED, `${layer.visible ? 'Esconder' : 'Mostrar'} ${layer.name}`, () => {
        sculpt.changeLayer(i, { visible: !layer.visible })
        layerChanged()
      }),
    )
    return row
  })
  const base = listRow({ name: 'Base', chosen: active === -1, choose: () => chooseLayer(-1) })
  $('layer-list').replaceChildren(...rows.reverse(), base) // a mais nova em cima
  const layer = sculpt.activeLayer
  $('layer-tools').hidden = !layer
  if (layer) showWeight(layer.weight)
}
function chooseLayer(i) {
  model.selected.sculpt.active = i
  refreshLayers()
}
function showWeight(weight) {
  const input = $('layer-weight')
  input.value = Math.round(weight * 100)
  input.style.setProperty('--fill', `${input.value}%`)
  $('layer-weight-text').textContent = `Intensidade: ${input.value}%`
}
let weightBefore = null // estado antes de começar a arrastar
$('layer-weight').oninput = (e) => {
  const { sculpt } = model.selected
  if (!idle() || !sculpt.activeLayer) return
  weightBefore ??= sculpt.layerState
  const weight = Number(e.target.value) / 100
  sculpt.applyLayers(sculpt.layers.map((l, i) => (i === sculpt.active ? { ...l, weight } : l)))
  showWeight(weight)
}
$('layer-weight').onchange = () => {
  if (!weightBefore) return
  const { sculpt } = model.selected
  sculpt.setLayers(sculpt.layers, sculpt.active, weightBefore)
  weightBefore = null
  layerChanged()
}
$('layer-add').onclick = () => {
  if (!idle()) return
  const { sculpt } = model.selected
  const used = new Set(sculpt.layers.map((l) => l.name))
  let n = 1
  while (used.has(`Camada ${n}`)) n++
  sculpt.addLayer(`Camada ${n}`)
  layerChanged()
}
for (const [id, action] of [['layer-bake', 'bakeLayer'], ['layer-remove', 'removeLayer']])
  $(id).onclick = () => {
    const { sculpt } = model.selected
    if (!idle() || !sculpt.activeLayer) return
    sculpt[action](sculpt.active)
    layerChanged()
  }
function setTab(tab) {
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', b.dataset.tab === tab)
  $('tab-pieces').hidden = tab !== 'pieces'
  $('tab-layers').hidden = tab !== 'layers'
}
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => setTab(b.dataset.tab)
setTab('pieces')

let toastTimer
function toast(text) {
  $('toast').textContent = text
  $('toast').dataset.show = 'true'
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => delete $('toast').dataset.show, 3500)
}

// ---------- menus de cor e câmera ----------
const MENUS = { 'color-open': 'color-menu', 'camera-open': 'camera-menu' }
function toggleMenu(button, open) {
  $(MENUS[button]).hidden = !open
  $(button).setAttribute('aria-expanded', open)
}
for (const [button, menu] of Object.entries(MENUS)) {
  $(button).onclick = () => toggleMenu(button, $(menu).hidden)
  addEventListener('pointerdown', (e) => {
    if (!$(menu).contains(e.target) && !$(button).contains(e.target)) toggleMenu(button, false)
  }, true)
}

function setClay(color) {
  clay = color
  localStorage.setItem('clay', color)
  syncScene()
  $('clay-dot').style.background = color
  // Em massinha clara, o círculo do pincel precisa ser escuro pra aparecer.
  const { l } = new THREE.Color(color).getHSL({}, THREE.SRGBColorSpace)
  ring.material.color.set(l > 0.8 ? '#6b3f27' : '#ffd9bd')
  for (const b of document.querySelectorAll('[data-clay]')) b.setAttribute('aria-pressed', b.dataset.clay === color)
}
const showColor = createColorPicker($('color-triangle'), (color) => {
  setClay(color)
  setUnsaved(true)
})
$('color-open').addEventListener('click', () => showColor(clay))
for (const b of document.querySelectorAll('[data-clay]')) {
  b.style.background = b.dataset.clay
  b.onclick = () => {
    setClay(b.dataset.clay)
    showColor(clay)
    setUnsaved(true)
  }
}

function setCamera(mode) {
  view.setMode(mode)
  localStorage.setItem('camera', mode)
  for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', b.dataset.view === mode)
}
for (const b of document.querySelectorAll('[data-view]')) b.onclick = () => {
  setCamera(b.dataset.view)
  toggleMenu('camera-open', false)
}
const savedCamera = localStorage.getItem('camera')
setCamera(document.querySelector(`[data-view="${CSS.escape(savedCamera ?? '')}"]`) ? savedCamera : 'orbit')
setClay(clay)

// ---------- pop-up com exemplo ----------
const preview = new BrushPreview($('popup-canvas'))
let popupTimer
/** anchor: botão ou controle ao lado de onde o pop-up aparece. */
function showPopup(anchor, title, text, brush, animate) {
  $('popup-title').textContent = title
  $('popup-text').textContent = text
  const example = brush !== 'place'
  $('popup-canvas').hidden = !example
  if (example) {
    // Mesma proporção do pincel na bola inicial, vista na distância normal.
    const radius = state.size * 0.0043
    preview.start({ brush, radius, strength: dabStrength(brush, 0.6) }, animate)
  } else preview.stop()
  const popup = $('popup')
  const a = anchor.getBoundingClientRect()
  const beside = !!anchor.closest('.brushes')
  const x = beside ? $('brushes').getBoundingClientRect().right + 12 : a.left + a.width / 2 - popup.offsetWidth / 2
  const y = beside ? a.top + a.height / 2 - popup.offsetHeight / 2 : a.top - popup.offsetHeight - 22
  popup.style.left = `${THREE.MathUtils.clamp(x, 12, innerWidth - popup.offsetWidth - 12)}px`
  popup.style.top = `${THREE.MathUtils.clamp(y, 12, innerHeight - popup.offsetHeight - 12)}px`
  popup.dataset.show = 'true'
  clearTimeout(popupTimer)
}
function hidePopup() {
  clearTimeout(popupTimer)
  delete $('popup').dataset.show
  preview.stop()
  sizing = false
}
const hidePopupIn = (ms) => {
  clearTimeout(popupTimer)
  popupTimer = setTimeout(hidePopup, ms)
}
addEventListener('pointerdown', (e) => {
  hidePopup()
  const editing = document.activeElement
  if (editing?.matches('.list input[type=text]') && e.target !== editing) editing.blur()
}, true)
function explainBrush(button) {
  const [title, text] = HINTS[button.dataset.brush].split(': ')
  showPopup(button, title, text[0].toUpperCase() + text.slice(1), button.dataset.brush, true)
}
function explainSlider(key) {
  const brush = state.brush === 'mask' && state.maskErase ? 'unmask' : state.brush
  const [title, text] = key === 'size'
    ? [`Tamanho: ${state.size}`, 'O círculo no modelo mostra o tamanho real.']
    : [`Força: ${state.strength}%`, 'Na caneta, apertar mais aumenta a força.']
  sizing = key === 'size'
  showPopup($(key), title, text, brush, false)
  hidePopupIn(1600)
}

for (const b of document.querySelectorAll('[data-brush]')) {
  b.onclick = () => {
    setBrush(b.dataset.brush)
    explainBrush(b)
    hidePopupIn(3500)
  }
  // Com mouse ou caneta parados em cima, explica antes mesmo de escolher.
  b.onpointerenter = () => {
    clearTimeout(popupTimer)
    popupTimer = setTimeout(() => explainBrush(b), 350)
  }
  b.onpointerleave = () => hidePopupIn(150)
}
for (const b of document.querySelectorAll('[data-set-mode]')) b.onclick = () => setMode(b.dataset.setMode)
for (const key of ['size', 'strength']) $(key).oninput = (e) => { setSlider(key, e.target.value); explainSlider(key) }
$('symmetry').onclick = () => setSymmetry(!state.symmetry)
$('undo').onclick = () => history('undo')
$('redo').onclick = () => history('redo')
$('zoom-in').onclick = () => view.zoom(0.82)
$('zoom-out').onclick = () => view.zoom(1.22)
$('center').onclick = () => frame()
$('remesh').onclick = remesh
$('detail').onchange = (e) => (state.detail = e.target.value)
$('mask-paint').onclick = () => setMaskErase(false)
$('mask-erase').onclick = () => setMaskErase(true)
$('mask-invert').onclick = () => changeMask((x) => 1 - x)
$('mask-clear').onclick = () => changeMask(() => 0)
for (const b of document.querySelectorAll('[data-gizmo]')) b.onclick = () => setGizmoMode(b.dataset.gizmo)
for (const b of document.querySelectorAll('[data-shape]')) b.onclick = () => addShape(b.dataset.shape)
$('piece-copy').onclick = duplicate
$('piece-mirror').onclick = mirrorPiece
$('piece-remove').onclick = removePiece
$('fuse').onclick = fuseAll
$('export').onclick = openPrint
$('height').oninput = showPrint
$('print-cancel').onclick = () => $('print').close()
$('print-form').onsubmit = (e) => { e.preventDefault(); print() }
$('help-close').onclick = () => $('help').close()
$('new').onclick = create
$('open').onclick = open
$('save').onclick = save
if (!desktop) $('open').hidden = $('save').hidden = $('export').hidden = true

addEventListener('keydown', (e) => {
  // No Mac, Cmd+H esconde o app; por isso só vale o Ctrl.
  if (e.ctrlKey && e.code === 'KeyH' && !$('print').open) {
    e.preventDefault()
    if (e.repeat) return
    if ($('help').open) $('help').close()
    else if (idle()) $('help').showModal()
    return
  }
  if (document.querySelector('dialog[open]')) return
  if (e.key === 'Escape') for (const button of Object.keys(MENUS)) toggleMenu(button, false)
  const key = e.key.toLowerCase()
  if (e.key === 'Alt') e.preventDefault()
  if (e.ctrlKey || e.metaKey) {
    const action = { z: () => history(e.shiftKey ? 'redo' : 'undo'), y: () => history('redo'), s: save, o: open }[key]
    if (action) {
      e.preventDefault()
      if (!e.repeat || key === 'z' || key === 'y') action()
    }
    return
  }
  if (e.target.matches('select')) return
  const brush = Object.keys(HINTS)[Number(key) - 1]
  if (brush && !stroke) setBrush(brush)
  if (key === 'delete' && state.brush === 'place') removePiece()
  if (key === '[') { setSlider('size', state.size - 8); explainSlider('size') }
  if (key === ']') { setSlider('size', state.size + 8); explainSlider('size') }
})
addEventListener('contextmenu', (e) => e.preventDefault())

function readPen(e) {
  if (e.pointerType === 'pen') pen = e.pressure
}
function showPen() {
  if (pen === null) return
  $('pen').dataset.found = 'true'
  $('pen-text').textContent = `Caneta: pressão ${Math.round(pen * 100)}%`
  $('pen-bar').style.transform = `scaleX(${pen})`
}

setMode(localStorage.getItem('mode') === 'full' ? 'full' : 'simple')
setSlider('size', state.size)
setSlider('strength', state.strength)
setSymmetry(true)
setMaskErase(false)
setGizmoMode('translate')
refresh()

// ---------- desenho na tela ----------
new ResizeObserver(() => {
  const { clientWidth: w, clientHeight: h } = canvas
  if (!w || !h) return
  renderer.setSize(w, h, false)
  view.resize()
}).observe(canvas)

const FORWARD = new THREE.Vector3(0, 0, 1)
function updateRing() {
  const r = canvas.getBoundingClientRect()
  const place = sizing ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : hover
  const hidden = drag || stroke?.grab || state.brush === 'place'
  const hit = place && !hidden && pick(place.x, place.y)
  ring.visible = !!hit
  canvas.style.cursor = hit ? 'none' : drag || stroke?.grab ? 'grabbing' : 'grab'
  if (!hit) return
  ring.position.copy(hit.point)
  ring.quaternion.setFromUnitVectors(FORWARD, hit.face.normal)
  ring.scale.setScalar(worldRadius(hit.point))
}

const showSides = createCompass($('compass'), frame)
let lastTime = performance.now()
renderer.setAnimationLoop((time) => {
  const seconds = Math.min(0.1, Math.max(0, time - lastTime) / 1000)
  lastTime = time
  walk(seconds)
  view.update(seconds)
  showSides(camera)
  preview.tick()
  for (const piece of model.pieces) piece.sculpt.flush()
  updateRing()
  showPen()
  renderer.render(scene, camera)
})
