import '@fontsource-variable/nunito'
import './style.css'
import * as THREE from 'three'
import { acceleratedRaycast } from 'three-mesh-bvh'
import { FreeCamera } from './camera.js'
import { createColorPicker, isColor } from './color.js'
import { createCompass } from './compass.js'
import { FUR_DEFAULTS, FurVisual, showPaint } from './fur.js'
import { Gizmo } from './gizmo.js'
import { HEADS } from './heads.js'
import { MM } from './hollow.js'
import { Model } from './model.js'
import { BrushPreview } from './preview.js'
import { packProject, unpackProject } from './project.js'
import { buildSphere, COAT_BRUSHES, oppositeOf } from './sculpt.js'
import { bounds, mirrorMesh, SHAPES } from './shapes.js'
import HeavyWorker from './worker.js?worker&inline'

const $ = (id) => document.getElementById(id)
const canvas = $('stage')

// ---------- descanso ----------
// Parado, o app não redesenha: só acorda quando alguém mexe ou algo muda.
let awakeUntil = 0
function wake() {
  awakeUntil = performance.now() + 1500
}
for (const type of ['pointermove', 'pointerdown', 'pointerup', 'wheel', 'keydown', 'keyup', 'input', 'click', 'resize', 'focus'])
  addEventListener(type, wake, { capture: true, passive: true })
document.addEventListener('visibilitychange', wake)

// ---------- cena ----------
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
const scene = new THREE.Scene()
const BACKGROUND = '#26272b'
scene.background = new THREE.Color(BACKGROUND)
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
const DEFAULT_CLAY = '#e9e5df'
let clay = localStorage.getItem('clay-color') // só existe se a pessoa escolheu uma cor
if (!isColor(clay)) clay = DEFAULT_CLAY
let model = new Model(newBall())
const visuals = new Map() // peça -> objeto na cena
const furs = new Map() // peça -> pelo
const furSettings = { ...FUR_DEFAULTS }

/** Deixa a cena igual à lista de peças. A peça escolhida fica mais clara. */
function syncScene() {
  for (const [piece, mesh] of visuals)
    if (!model.pieces.includes(piece)) {
      scene.remove(mesh)
      mesh.material.dispose()
      visuals.delete(piece)
      furs.get(piece).dispose()
      furs.delete(piece)
    }
  for (const piece of model.pieces) {
    let mesh = visuals.get(piece)
    if (!mesh) {
      mesh = new THREE.Mesh(piece.sculpt.geometry, new THREE.MeshStandardMaterial({ roughness: 0.72, vertexColors: true }))
      mesh.raycast = acceleratedRaycast
      mesh.frustumCulled = false
      mesh.matrixAutoUpdate = false
      mesh.userData.piece = piece
      mesh.userData.paintDim = showPaint(mesh.material)
      visuals.set(piece, mesh)
      const fur = new FurVisual(piece.sculpt, furSettings)
      furs.set(piece, fur)
      mesh.add(fur.object)
      scene.add(mesh)
    }
    const dim = piece === model.selected ? 1 : 0.5
    mesh.material.color.set(clay).multiplyScalar(dim)
    mesh.userData.paintDim.value = dim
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
// Bolinha no centro do pincel e, com simetria, outra onde ele age do outro lado.
const dot = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: '#ffd9bd', depthTest: false, transparent: true, opacity: 0.9 }))
dot.renderOrder = 2
dot.visible = false
const twin = dot.clone()
scene.add(dot, twin)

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
  place: 'Mover: setas levam, círculos giram, cubos esticam. A bolinha do canto muda o tamanho todo.',
  lasso: 'Laço: contorne uma parte e solte. Tudo o que ficar dentro é cortado.',
  paint: 'Pintar: passe a caneta pra colorir. A cor não vai pra impressora.',
  fur: 'Pelo: passe a caneta pra nascer pelo. Ele só aparece na tela.',
}
// Tecla de cada ferramenta. W, A, S, D, Q e E são da câmera.
const HOTKEYS = { pull: '1', push: '2', smooth: '3', grab: '4', inflate: '5', clay: '6', crease: '7', flatten: '8', mask: '9', lasso: 'l', place: 'g', paint: 'p', fur: 'f' }
const SIMPLE = ['pull', 'push', 'smooth', 'grab', 'inflate', 'lasso', 'place', 'paint', 'fur']
const DETAIL = { low: 50000, medium: 150000, high: 350000 }
const state = { brush: 'pull', size: 60, strength: 50, symmetry: true, mode: 'simple', detail: 'medium', maskErase: false, paint: 'paint', fur: 'fur', ink: '#d2682a' }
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
  hardness: state.strength / 100, // mais força sobe mais duro
  ray: raycaster.ray,
  symmetry: state.symmetry,
})

// O mouse não tem pressão, então usa um valor fixo no meio.
const pressureOf = (e) => (e.pointerType === 'pen' ? e.pressure : 0.5)

const SPACING = 0.22 // distância entre toques, em relação ao tamanho
const LIFTED = ['pull', 'clay']
const CLOSE = { pull: 0.08, clay: 0.08, push: 0.11 }
function dabStrength(brush, pressure) {
  const force = (state.strength / 50) * Math.pow(pressure, 1.4)
  // Curva: pouca força mal mexe, muita força mexe bastante.
  const curved = force * Math.sqrt(state.strength / 50)
  if (COAT_BRUSHES.includes(brush)) return Math.min(1, force * 1.6)
  return brush === 'smooth' ? Math.min(2.5, force * 2.2) : ['mask', 'unmask'].includes(brush) ? Math.min(1, force * 2.2) : curved * 1.6
}
/** share: parte da força, quando os toques vêm mais juntos. */
function dabAt(x, y, pressure, share = 1) {
  const hit = pick(x, y)
  if (!hit) return
  // O bico que vem na direção da câmera para antes de encostar nela.
  const depth = depthOf(hit.point)
  stroke.depth ??= depth
  if (LIFTED.includes(stroke.brush) && depth < stroke.depth * 0.45) return
  const at = target(hit)
  // O bico vem na direção da câmera: sem isto o círculo encolheria enquanto ele cresce.
  if (LIFTED.includes(stroke.brush)) at.radius = stroke.radius ??= at.radius
  if (COAT_BRUSHES.includes(stroke.brush)) {
    at.color = inkNumbers()
    if (stroke.last && stroke.last.distanceToSquared(hit.point) > 1e-10) at.move = hit.point.clone().sub(stroke.last).normalize()
    stroke.last = hit.point.clone()
  }
  stroke.piece.sculpt.dab(stroke.brush, at, dabStrength(stroke.brush, pressure) * share)
}

/** O que o pincel escolhido faz agora: Pelo, por exemplo, pode colocar, tirar ou pentear. */
function activeBrush() {
  if (state.brush === 'mask') return state.maskErase ? 'unmask' : 'mask'
  if (state.brush === 'paint' || state.brush === 'fur') return state[state.brush]
  return state.brush
}
const inkNumbers = () => [1, 3, 5].map((i) => parseInt(state.ink.slice(i, i + 2), 16) / 255)
function brushFor(e) {
  let brush = activeBrush()
  if (e.altKey || e.button === 5) brush = oppositeOf(brush) // Alt ou borracha da caneta
  return brush
}

function startStroke(e, hit) {
  const { piece } = hit.object.userData
  select(piece)
  const { sculpt } = piece
  if (!sculpt.canSculpt && !['mask', 'paint', 'fur'].includes(state.brush)) {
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
  // Borda dura deixa degraus: nesses pincéis os toques vêm mais juntos e mais fracos.
  const step = Math.max(2, state.size * (CLOSE[stroke.brush] ?? SPACING))
  let share = CLOSE[stroke.brush] ? Math.min(1, step / (state.size * SPACING)) : 1
  if (stroke.brush === 'push') share **= 0.5 // nele a força conta duas vezes: na velocidade e na profundidade
  let distance = Math.hypot(x1 - stroke.x, y1 - stroke.y)
  while (distance >= step) {
    const t = step / distance
    stroke.x += (x1 - stroke.x) * t
    stroke.y += (y1 - stroke.y) * t
    stroke.pressure += (p1 - stroke.pressure) * t
    dabAt(stroke.x, stroke.y, stroke.pressure, share)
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
  // Onde esticou, a malha ganha detalhe sozinha. O aviso só aparece se ela já estiver cheia.
  if (result.stretched && piece.sculpt.refine()) result.stretched = false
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
  wake()
  syncScene()
  refreshHistory()
  refreshPieces()
  refreshLayers()
  showHint()
  attachGizmo()
}
/** Volta a câmera pra frente, mostrando o modelo inteiro. */
function frame(side) {
  if (!model.pieces.length) return view.reset(undefined, undefined, side)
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
const gizmo = new Gizmo(view, $('gizmo-label'))
scene.add(gizmo.object)

function attachGizmo() {
  if (state.brush !== 'place' || !model.selected) return gizmo.hide()
  gizmo.show(model.selected.sculpt.bvh.getBoundingBox(new THREE.Box3()).getCenter(new THREE.Vector3()))
}
function dragPiece(e) {
  const mesh = visuals.get(model.selected)
  mesh.matrix.copy(gizmo.move(e.clientX, e.clientY))
  mesh.matrixWorldNeedsUpdate = true
}
function dropPiece() {
  gizmo.end()
  const piece = model.selected
  const mesh = visuals.get(piece)
  if (mesh.matrix.equals(new THREE.Matrix4())) return
  piece.sculpt.transform(mesh.matrix)
  mesh.matrix.identity()
  mesh.matrixWorldNeedsUpdate = true
  model.changed(piece)
  afterChange()
}

// ---------- laço ----------
let lasso = null // { id, points }
function drawLasso() {
  $('lasso').toggleAttribute('data-on', !!lasso)
  $('lasso-line').setAttribute('points', lasso?.points.map((p) => p.join()).join(' ') ?? '')
}
function extendLasso(e) {
  const last = lasso.points.at(-1)
  if (Math.hypot(e.clientX - last[0], e.clientY - last[1]) < 3) return
  lasso.points.push([e.clientX, e.clientY])
  drawLasso()
}
async function cutLasso() {
  let { points } = lasso
  lasso = null
  drawLasso()
  let area = 0
  points.forEach(([x, y], i) => {
    const [a, b] = points[(i + 1) % points.length]
    area += (x * b - a * y) / 2
  })
  if (points.length < 3 || Math.abs(area) < 80 || !idle()) return
  const every = Math.ceil(points.length / 240)
  points = points.filter((_, i) => i % every === 0)
  const r = canvas.getBoundingClientRect()
  const shape = {
    matrix: new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).toArray(),
    width: r.width,
    height: r.height,
    pixel: view.pixelSize(1),
  }
  const meshes = await run('Cortando…', {
    job: 'trim',
    meshes: model.pieces.map(shapeOf),
    points: points.map(([x, y]) => [x - r.left, y - r.top]),
    view: shape,
    symmetry: state.symmetry,
  })
  if (!meshes || meshes.every((m) => m === undefined)) return meshes && toast('O laço não pegou nenhuma peça.')
  const hadLayers = model.pieces.some((p, i) => meshes[i] && p.sculpt.layers.length)
  model.swapAll(meshes)
  setStretched(null)
  afterChange()
  toast(hadLayers ? 'Cortado. As camadas foram juntadas; dá pra desfazer.' : 'Cortado. Ctrl+Z desfaz.')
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
  if (stroke || lasso || busy || gizmo.dragging) return
  canvas.setPointerCapture(e.pointerId)
  if (e.button === 0 && !drag && !fingers.size && gizmo.begin(e.clientX, e.clientY)) {
    gizmo.drag.id = e.pointerId
    return
  }
  if (e.pointerType === 'touch') {
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    view.hold()
    return
  }
  if (drag) return
  const sculpting = (e.button === 0 || e.button === 5) && !e.shiftKey && !e.ctrlKey && !e.metaKey
  if (sculpting && state.brush === 'lasso') {
    lasso = { id: e.pointerId, points: [[e.clientX, e.clientY]] }
    return
  }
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
  if (gizmo.drag?.id === e.pointerId) return dragPiece(e)
  if (e.pointerType === 'touch') return moveFinger(e)
  hover = { x: e.clientX, y: e.clientY }
  if (gizmo.dragging) return
  if (lasso?.id === e.pointerId) {
    for (const point of e.getCoalescedEvents?.() ?? [e]) extendLasso(point)
    return
  }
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
  if (lasso?.id === e.pointerId) {
    if (e.type === 'pointerup') return void cutLasso()
    lasso = null // interrompido: não corta nada
    drawLasso()
  }
  if (gizmo.drag?.id === e.pointerId) dropPiece()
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
  if (!WALK[e.code] || e.ctrlKey || e.metaKey || e.altKey || homeOpen() || document.querySelector('dialog[open]') || e.target.matches('select')) return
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
const idle = () => !busy && !stroke && !lasso && !gizmo.dragging

/** Só a forma final, sem as camadas: é o que o trabalho pesado precisa. */
const shapeOf = ({ sculpt: { positions, index, mask, fur, head } }) => ({ positions, index, mask, fur, head })

async function remesh() {
  if (!idle() || !model.selected) return
  const piece = model.selected
  const mesh = await run('Refazendo a malha…', { job: 'remesh', mesh: shapeOf(piece), vertices: detail() })
  if (!mesh) return
  const hadLayers = piece.sculpt.layers.length > 0
  mesh.head = piece.sculpt.head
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
  if (!idle() || !model.selected) return
  const { sculpt } = model.selected
  model.add(baseName(model.selected), change(sculpt.data))
  afterChange()
}
const duplicate = () =>
  copyPiece(({ positions, index, mask, fur, head }) => ({
    positions: positions.map((x, i) => (i % 3 === 0 ? x + 0.2 : x)),
    index: index.slice(),
    mask: mask.slice(),
    fur: fur?.slice(),
    head: head && { ...head, matrix: new THREE.Matrix4().makeTranslation(0.2, 0, 0).multiply(new THREE.Matrix4().fromArray(head.matrix)).toArray() },
  }))
function mirrorPiece() {
  if (!model.selected) return
  const { min, max } = bounds([model.selected.sculpt.data])
  if (Math.abs(min[0] + max[0]) < (max[0] - min[0]) * 0.1) {
    toast('Essa peça está no meio. Leve pra um lado antes de espelhar.')
    return
  }
  copyPiece(mirrorMesh)
}
function removePiece() {
  if (!idle() || !model.selected) return
  const { name } = model.selected
  if (!model.remove(model.selected)) return
  afterChange()
  toast(`${name} foi excluído. Ctrl+Z traz de volta.`)
}
async function fuseAll() {
  if (!idle() || model.pieces.length < 2) return
  const mesh = await run('Fundindo as peças…', { job: 'fuse', meshes: model.pieces.map(shapeOf), vertices: detail() })
  if (!mesh) return
  // Orelhas e outras peças coladas numa cabeça não impedem de virar máscara depois.
  const heads = model.pieces.filter((p) => p.sculpt.head)
  if (heads.length === 1) mesh.head = heads[0].sculpt.head
  model.replaceAll('Modelo 1', mesh)
  setStretched(null)
  afterChange()
  toast('Tudo virou uma peça só. Dá pra desfazer.')
}

// ---------- cabeças e máscaras prontas ----------
const thumbs = import.meta.glob('./thumbs/*.webp', { eager: true, query: '?url', import: 'default' })
const gallery = { kind: 'head', fur: true }
function setGallery(change) {
  Object.assign(gallery, change)
  for (const b of document.querySelectorAll('[data-kind]')) b.setAttribute('aria-pressed', b.dataset.kind === gallery.kind)
  $('heads-fur').setAttribute('aria-checked', gallery.fur)
}
for (const group of new Set(Object.values(HEADS).map((h) => h.group))) {
  const section = document.createElement('section')
  const title = document.createElement('h3')
  title.textContent = group
  const row = document.createElement('div')
  for (const [id, h] of Object.entries(HEADS)) {
    if (h.group !== group) continue
    const b = document.createElement('button')
    b.dataset.head = id
    const image = new Image()
    image.src = thumbs[`./thumbs/${id}.webp`]
    image.alt = ''
    b.append(image, h.name)
    b.onclick = () => addHead(id)
    row.append(b)
  }
  section.append(title, row)
  $('heads-list').append(section)
}
async function addHead(id) {
  if (!idle()) return
  $('heads').close()
  const mask = gallery.kind === 'mask'
  const mesh = await run(mask ? 'Criando a máscara…' : 'Criando a cabeça…', { job: 'head', id, fur: gallery.fur, mask })
  if (!mesh) return
  const name = `${HEADS[id].group} ${HEADS[id].name.toLowerCase()}`
  const untouched = model.pieces.length === 1 && model.pieces[0].name === 'Bola 1' && !model.undoStack.length
  if (untouched) model.replaceAll(name, mesh)
  else {
    // Ao lado do que já existe, sem sobrepor.
    const shift = model.pieces.length ? bounds(model.meshes).max[0] - bounds([mesh]).min[0] + 0.2 : 0
    for (let i = 0; i < mesh.positions.length; i += 3) mesh.positions[i] += shift
    mesh.head.matrix[12] += shift
    model.add(name, mesh)
  }
  if (gallery.fur) setFurVisible(true)
  afterChange()
  frame()
}
async function wear() {
  const piece = model.selected
  if (!idle() || !piece?.sculpt.head || piece.sculpt.head.worn) return
  const mesh = await run('Transformando em máscara…', { job: 'wearable', mesh: shapeOf(piece) })
  if (!mesh) return
  piece.sculpt.replace(mesh)
  model.changed(piece)
  setStretched(null)
  afterChange()
  toast('Virou máscara: oca, aberta atrás e com furos nos olhos. Dá pra desfazer.')
}

// ---------- exportar pra impressora ----------
/** Altura em mm pra máscara servir num rosto, ou null se não há máscara. */
function wearHeight() {
  const head = model.pieces.find((p) => p.sculpt.head?.worn)?.sculpt.head
  if (!head) return null
  const { min, max } = bounds(model.meshes)
  const scale = Math.cbrt(Math.abs(new THREE.Matrix4().fromArray(head.matrix).determinant()))
  return Math.round(((max[1] - min[1]) * MM) / scale)
}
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
  if (!model.pieces.length) return toast('Não tem nenhuma peça pra exportar.')
  const height = wearHeight()
  $('wear-size').hidden = !height
  if (height) $('height').value = height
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
  wake()
  document.body.toggleAttribute('data-busy', busy)
  $('busy').textContent = text ?? ''
}

// ---------- projeto ----------
const desktop = window.desktop // só existe dentro do app instalado
function setUnsaved(value) {
  unsaved = value
  desktop?.setUnsaved(value)
}
/** Foto do que está na tela agora, sem o pincel nem as setas. */
async function takeThumb() {
  const shown = [ring, gizmo.object].map((o) => [o, o.visible])
  for (const [o] of shown) o.visible = false
  scene.background.set('#303237') // a cor dos cartões em Meus projetos
  renderer.render(scene, camera)
  scene.background.set(BACKGROUND)
  const small = new OffscreenCanvas(400, 300)
  const scale = Math.max(small.width / canvas.width, small.height / canvas.height)
  const w = canvas.width * scale, h = canvas.height * scale
  small.getContext('2d').drawImage(canvas, (small.width - w) / 2, (small.height - h) / 2, w, h)
  for (const [o, visible] of shown) o.visible = visible
  wake()
  return new Uint8Array(await (await small.convertToBlob({ type: 'image/webp', quality: 0.85 })).arrayBuffer())
}
function setProject(name) {
  $('project-name').textContent = name ?? ''
}
async function save() {
  if (!desktop || !idle()) return false
  setBusy('Salvando…')
  try {
    const thumb = await takeThumb().catch(() => null)
    const bytes = await packProject({ color: clay, fur: furSettings, pieces: model.pieces.map(({ name, sculpt }) => ({ name, mesh: sculpt.data })) })
    const name = await desktop.save(bytes, thumb)
    setProject(name)
    setUnsaved(false)
    toast(`Salvo em Meus projetos: ${name}`)
    return true
  } catch (error) {
    console.error(error)
    toast('Não deu pra salvar. Veja se há espaço no computador e tente de novo.')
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
async function openProject(name) {
  if (!idle() || !(await mayDiscard())) return
  try {
    const { pieces, color, fur } = await unpackProject(await desktop.read(name))
    await desktop.opened(name)
    if (isColor(color)) setClay(color)
    for (const key of FUR_SLIDERS) if (Number.isFinite(fur?.[key])) setFur(key, fur[key])
    setFurVisible(fur?.visible !== false)
    show(pieces)
    setProject(name)
    closeHome()
  } catch (error) {
    toast(error.message.startsWith('Este') ? error.message : 'Não deu pra abrir esse projeto.')
  }
}
async function create() {
  if (!idle() || !(await mayDiscard())) return
  await desktop?.forget()
  show(newBall())
  setProject(null)
  closeHome()
}

// ---------- tela inicial: os projetos ----------
let working = false // já existe um modelo aberto pra onde voltar
const homeOpen = () => !$('home').hidden
/** Atrás da tela inicial nada recebe toque nem teclado. */
function coverStage(on) {
  $('home').hidden = !on
  for (const el of document.body.children) if (!['home', 'toast', 'busy'].includes(el.id) && el.localName !== 'dialog') el.inert = on
}
function closeHome() {
  working = true
  coverStage(false)
}
async function openHome() {
  if (!desktop || !idle()) return
  try {
    await refreshHome()
    coverStage(true)
  } catch (error) {
    console.error(error)
    toast('Não deu pra ler a pasta de projetos.')
  }
}
const when = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
async function refreshHome() {
  const { version, update, current, projects } = await desktop.list()
  $('version').textContent = `Versão ${version}`
  $('home-back').hidden = !working
  if (update) showUpdate(update)
  const fresh = document.createElement('button')
  fresh.className = 'new-project'
  fresh.innerHTML = '<svg viewBox="0 0 32 32"><path d="M16 6v20M6 16h20" /></svg>Novo projeto'
  fresh.onclick = create
  $('projects').replaceChildren(fresh, ...projects.map((p) => projectCard(p, p.name === current)))
}
function projectCard({ name, modified, thumb }, isOpen) {
  const card = document.createElement('article')
  const openIt = document.createElement('button')
  openIt.className = 'picture'
  openIt.setAttribute('aria-label', `Abrir ${name}`)
  if (thumb) {
    const image = new Image()
    image.src = thumb
    image.alt = ''
    openIt.append(image)
  } else openIt.textContent = 'Sem miniatura ainda'
  // O que já está aberto só volta pra tela: reabrir perderia o que não foi salvo.
  openIt.onclick = () => (isOpen && working ? closeHome() : openProject(name))
  const row = document.createElement('div')
  row.className = 'about'
  const label = document.createElement('div')
  const title = document.createElement('strong')
  title.textContent = title.title = name
  const date = document.createElement('span')
  date.textContent = isOpen && working ? 'Aberto agora' : when.format(modified)
  label.append(title, date)
  row.append(
    label,
    iconButton('icon', PENCIL, `Renomear ${name}`, () => renameProject(label, name)),
    iconButton('icon', TRASH, `Apagar ${name}`, () => removeProject(name, isOpen)),
  )
  card.append(openIt, row)
  return card
}
function renameProject(label, name) {
  editName(label, name, 'Nome do projeto', async (text) => {
    try {
      const next = await desktop.rename(name, text)
      if ($('project-name').textContent === name) setProject(next)
    } catch {
      toast('Não deu pra trocar o nome.')
    }
    await refreshHome()
  }, refreshHome)
}
async function removeProject(name, isOpen) {
  try {
    if (!(await desktop.remove(name))) return
    // O modelo continua na tela; salvar cria um projeto novo.
    if (isOpen && working) {
      setProject(null)
      setUnsaved(true)
    }
    await refreshHome()
  } catch {
    toast('Não deu pra apagar esse projeto.')
  }
}
$('home-back').onclick = closeHome
$('home-folder').onclick = () => desktop.folder()
$('home-bring').onclick = async () => {
  try {
    const name = await desktop.bring()
    if (!name) return
    await refreshHome()
    toast(`${name} agora está em Meus projetos.`)
  } catch {
    toast('Não deu pra trazer esse arquivo.')
  }
}
function showUpdate(version) {
  $('update').hidden = false
  $('update-text').textContent = `A versão ${version} está pronta. Seus projetos continuam aqui.`
  $('update-chip').hidden = false
  $('update-chip').textContent = `Atualizar pra ${version}`
}
desktop?.onUpdate(showUpdate)
$('update-go').onclick = $('update-chip').onclick = async () => {
  if (!idle() || !(await mayDiscard())) return
  setBusy('Atualizando. O app fecha e abre sozinho…')
  desktop.installUpdate()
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
let lastBrush = 'pull' // pra onde a tecla G volta
function setBrush(brush) {
  if (state.mode === 'simple' && !SIMPLE.includes(brush)) return
  state.brush = brush
  for (const b of document.querySelectorAll('[data-brush]')) b.setAttribute('aria-pressed', b.dataset.brush === brush)
  showHint()
  $('mask-tools').hidden = brush !== 'mask'
  for (const name of ['place', 'paint', 'fur']) $(`${name}-tools`).hidden = brush !== name
  if (brush !== 'place') lastBrush = brush
  $('strength').disabled = brush === 'grab' || brush === 'lasso'
  $('size').disabled = brush === 'lasso'
  $('settings').hidden = brush === 'place'
  attachGizmo()
}
function showHint() {
  const needed = !!stretched && stretched === model.selected
  $('remesh').toggleAttribute('data-hint', needed)
  $('hint').hidden = !needed
  $('hint').textContent = 'A forma esticou bastante. Toque em "Refazer malha" pra recuperar o detalhe.'
}
function setStretched(piece) {
  stretched = piece
  showHint()
}
/** Troca o nome ali mesmo na lista. Enter confirma, Esc cancela. */
function editName(row, name, label, rename, cancel = refresh) {
  const input = document.createElement('input')
  input.type = 'text'
  input.maxLength = 40
  input.value = name
  input.setAttribute('aria-label', label)
  let done = false
  const finish = (keep) => {
    if (done) return
    done = true
    if (!keep) return cancel()
    const result = rename(input.value)
    if (result instanceof Promise) return // quem chamou atualiza a tela quando terminar
    if (result) afterChange()
    else cancel()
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
const TRASH = '<svg viewBox="0 0 32 32"><path d="M6 9h20M12 9V5h8v4M9 9l1 18h12l1-18M14 14v8m4-8v8" /></svg>'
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
function listRow({ name, chosen, choose, label, rename, remove }) {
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
    if (remove) {
      row.classList.add('can-remove')
      row.append(iconButton('trash', TRASH, `Excluir ${name}`, remove))
    }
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
        remove: removePiece,
      }),
    ),
  )
  const alone = model.pieces.length < 2
  $('fuse').hidden = alone
  const head = model.selected?.sculpt.head
  $('wear').hidden = !head || head.worn
  for (const id of ['piece-copy', 'piece-mirror', 'piece-remove']) $(id).disabled = !model.selected
}
function setMode(mode) {
  state.mode = mode
  localStorage.setItem('mode', mode)
  document.body.dataset.mode = mode
  for (const b of document.querySelectorAll('[data-set-mode]')) b.setAttribute('aria-pressed', b.dataset.setMode === mode)
  setBrush(mode === 'simple' && !SIMPLE.includes(state.brush) ? 'pull' : state.brush)
}
/** Tira ou põe o valor num controle e pinta a parte cheia. Devolve o número já dentro dos limites. */
function fill(input, value) {
  input.value = value
  input.style.setProperty('--fill', `${((input.value - input.min) / (input.max - input.min)) * 100}%`)
  return Number(input.value)
}
function setSlider(key, value) {
  state[key] = fill($(key), value)
}
const FUR_SLIDERS = ['length', 'volume', 'curl']
function setFur(key, value) {
  furSettings[key] = fill($(`fur-${key}`), value)
}
function setFurVisible(on) {
  furSettings.visible = on
  $('fur-visible').setAttribute('aria-checked', on)
}
/** Escolhe o que Pintar e Pelo fazem. */
function setTool(tool) {
  state[['paint', 'unpaint'].includes(tool) ? 'paint' : 'fur'] = tool
  for (const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', [state.paint, state.fur].includes(b.dataset.tool))
}
/** Pinta ou cobre de pelo a peça escolhida inteira. */
function coatAll(fn) {
  if (!idle() || !model.selected?.sculpt.changeFur(fn)?.changed) return
  model.changed(model.selected)
  afterChange()
}
function setInk(color) {
  state.ink = color
  for (const dot of document.querySelectorAll('[data-ink] .dot')) dot.style.background = color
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
  if (!idle() || !model.selected?.sculpt.changeMask(fn).changed) return
  model.changed(model.selected)
  afterChange()
}

// ---------- camadas da peça escolhida ----------
function layerChanged() {
  model.changed(model.selected)
  afterChange()
}
function refreshLayers() {
  $('layer-add').disabled = !model.selected
  if (!model.selected) {
    $('layer-list').replaceChildren()
    $('layer-tools').hidden = true
    return
  }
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
  if (!idle() || !model.selected) return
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
const MENUS = { 'file-open': 'file-menu', 'camera-open': 'camera-menu', 'add-open': 'add-menu', 'fur-open': 'fur-menu' }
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

for (const menu of ['file-menu', 'add-menu'])
  $(menu).addEventListener('click', () => toggleMenu(Object.keys(MENUS).find((b) => MENUS[b] === menu), false))

function setClay(color) {
  clay = color
  syncScene()
  $('clay-dot').style.background = color
  // Em massinha clara, o círculo do pincel precisa ser escuro pra aparecer.
  const { l } = new THREE.Color(color).getHSL({}, THREE.SRGBColorSpace)
  ring.material.color.set(l > 0.8 ? '#6b3f27' : '#ffd9bd')
}
// O mesmo menu serve pra massinha e pra tinta dos pincéis Pintar e Pelo.
const COLOR_TARGETS = {
  clay: { title: 'Cor da massinha', get: () => clay, set: (color) => { setClay(color); localStorage.setItem('clay-color', color); setUnsaved(true) } },
  ink: { title: 'Cor do pincel', get: () => state.ink, set: setInk },
}
let colorTarget = COLOR_TARGETS.clay
function pickColor(color) {
  colorTarget.set(color)
  for (const b of document.querySelectorAll('[data-clay]')) b.setAttribute('aria-pressed', b.dataset.clay === color)
}
const showColor = createColorPicker($('color-triangle'), pickColor)
function openColor(button, target) {
  const menu = $('color-menu')
  if (!menu.hidden && colorTarget === target) return (menu.hidden = true)
  colorTarget = target
  $('color-title').textContent = target.title
  for (const b of document.querySelectorAll('[data-clay]')) b.setAttribute('aria-pressed', b.dataset.clay === target.get())
  showColor(target.get())
  menu.hidden = false
  const a = button.getBoundingClientRect()
  const below = a.bottom + 12 + menu.offsetHeight < innerHeight
  menu.style.left = `${THREE.MathUtils.clamp(a.left, 12, innerWidth - menu.offsetWidth - 12)}px`
  menu.style.top = `${below ? a.bottom + 12 : Math.max(12, a.top - menu.offsetHeight - 12)}px`
}
$('color-open').onclick = (e) => openColor(e.currentTarget, COLOR_TARGETS.clay)
for (const b of document.querySelectorAll('[data-ink]')) b.onclick = () => openColor(b, COLOR_TARGETS.ink)
addEventListener('pointerdown', (e) => {
  if (!$('color-menu').contains(e.target) && !e.target.closest?.('#color-open, [data-ink]')) $('color-menu').hidden = true
}, true)
for (const b of document.querySelectorAll('[data-clay]')) {
  b.style.background = b.dataset.clay
  b.onclick = () => {
    pickColor(b.dataset.clay)
    showColor(b.dataset.clay)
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
  const example = brush !== 'place' && brush !== 'lasso'
  $('popup-canvas').hidden = !example
  if (example) {
    // Mesma proporção do pincel na bola inicial, vista na distância normal.
    const radius = state.size * 0.0043
    preview.start({ brush, radius, strength: dabStrength(brush, 0.6), hardness: state.strength / 100, color: inkNumbers() }, animate)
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
  if (editing?.matches('.list input[type=text], .about input') && e.target !== editing) editing.blur()
}, true)
function explainBrush(button) {
  const [title, text] = HINTS[button.dataset.brush].split(': ')
  showPopup(button, title, text[0].toUpperCase() + text.slice(1), button.dataset.brush, true)
}
function explainSlider(key) {
  const brush = activeBrush()
  const [title, text] = key === 'size'
    ? [`Tamanho: ${state.size}`, 'O círculo no modelo mostra o tamanho real.']
    : [`Força: ${state.strength}%`, 'Na caneta, apertar mais aumenta a força.']
  sizing = key === 'size'
  showPopup($(key), title, text, brush, false)
  hidePopupIn(1600)
}

for (const b of document.querySelectorAll('[data-brush]')) {
  const key = document.createElement('kbd')
  key.textContent = HOTKEYS[b.dataset.brush].toUpperCase()
  key.ariaHidden = 'true'
  b.append(key)
  b.setAttribute('aria-keyshortcuts', key.textContent)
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
for (const b of document.querySelectorAll('[data-tool]')) b.onclick = () => setTool(b.dataset.tool)
$('paint-all').onclick = () => {
  const color = inkNumbers()
  coatAll((fur, o) => {
    fur.set(color, o + 4)
    fur[o + 7] = 1
  })
}
$('fur-all').onclick = () => {
  const color = inkNumbers()
  coatAll((fur, o) => {
    // Onde já há pintura, o pelo nasce da cor dela.
    if (fur[o + 7] < 0.05) {
      fur.set(color, o + 4)
      fur[o + 7] = 1
    }
    fur[o] = Math.max(fur[o], 0.8)
  })
}
for (const key of FUR_SLIDERS) $(`fur-${key}`).oninput = (e) => { setFur(key, e.target.value); setUnsaved(true) }
$('fur-visible').onclick = () => { setFurVisible(!furSettings.visible); setUnsaved(true) }
$('heads-open').onclick = () => idle() && $('heads').showModal()
$('heads-close').onclick = () => $('heads').close()
$('heads-fur').onclick = () => setGallery({ fur: !gallery.fur })
for (const b of document.querySelectorAll('[data-kind]')) b.onclick = () => setGallery({ kind: b.dataset.kind })
$('wear').onclick = wear
$('wear-size').onclick = () => { $('height').value = wearHeight(); showPrint() }
$('help-open').onclick = () => idle() && $('help').showModal()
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
$('open').onclick = openHome
$('save').onclick = save
if (desktop) openHome()
else $('open').hidden = $('save').hidden = $('export').hidden = true

addEventListener('keydown', (e) => {
  // No Mac, Cmd+H esconde o app; por isso só vale o Ctrl.
  if (e.ctrlKey && e.code === 'KeyH' && !$('print').open && !$('heads').open && !homeOpen()) {
    e.preventDefault()
    if (e.repeat) return
    if ($('help').open) $('help').close()
    else if (idle()) $('help').showModal()
    return
  }
  if (document.querySelector('dialog[open]') || homeOpen()) return
  if (e.key === 'Escape') $('color-menu').hidden = true
  if (e.key === 'Escape') for (const button of Object.keys(MENUS)) toggleMenu(button, false)
  const key = e.key.toLowerCase()
  if (e.key === 'Alt') e.preventDefault()
  if (e.ctrlKey || e.metaKey) {
    const action = { z: () => history(e.shiftKey ? 'redo' : 'undo'), y: () => history('redo'), s: save, o: openHome }[key]
    if (action) {
      e.preventDefault()
      if (!e.repeat || key === 'z' || key === 'y') action()
    }
    return
  }
  if (e.target.matches('select')) return
  const brush = Object.keys(HOTKEYS).find((name) => HOTKEYS[name] === key)
  // Mover de novo volta pro pincel de antes.
  if (brush && !e.repeat && idle()) setBrush(brush === 'place' && state.brush === 'place' ? lastBrush : brush)
  if (key === 'delete' && !e.repeat) removePiece()
  if (key === '[') { setSlider('size', state.size - 8); explainSlider('size') }
  if (key === ']') { setSlider('size', state.size + 8); explainSlider('size') }
  // "=" é a mesma tecla do "+", sem o Shift.
  const force = { '+': 5, '=': 5, '-': -5, _: -5 }[key]
  if (force && !$('strength').disabled) { setSlider('strength', state.strength + force); explainSlider('strength') }
})
addEventListener('contextmenu', (e) => e.preventDefault())

function readPen(e) {
  if (e.pointerType === 'pen') pen = e.pressure
}
function showPen() {
  if (pen === null) return
  $('pen').hidden = false
  $('pen-text').textContent = `Pressão ${Math.round(pen * 100)}%`
  $('pen-bar').style.transform = `scaleX(${pen})`
}

setMode(localStorage.getItem('mode') === 'full' ? 'full' : 'simple')
setSlider('size', state.size)
setSlider('strength', state.strength)
setSymmetry(true)
setMaskErase(false)
setTool('paint')
setTool('fur')
setInk(state.ink)
for (const key of FUR_SLIDERS) setFur(key, furSettings[key])
setFurVisible(true)
setGallery({})
refresh()

// ---------- desenho na tela ----------
new ResizeObserver(() => {
  const { clientWidth: w, clientHeight: h } = canvas
  if (!w || !h) return
  renderer.setSize(w, h, false)
  view.resize()
  wake()
}).observe(canvas)

const FORWARD = new THREE.Vector3(0, 0, 1)
function updateRing() {
  const r = canvas.getBoundingClientRect()
  const place = sizing ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : hover
  const onHandle = gizmo.dragging || (state.brush === 'place' && hover && gizmo.hover(hover.x, hover.y))
  const hidden = drag || stroke?.grab || state.brush === 'place' || state.brush === 'lasso'
  const hit = place && !hidden && pick(place.x, place.y)
  ring.visible = dot.visible = !!hit
  twin.visible = !!hit && state.symmetry
  canvas.style.cursor = hit ? 'none' : onHandle ? 'pointer' : state.brush === 'lasso' && !drag ? 'crosshair' : drag || stroke?.grab ? 'grabbing' : 'grab'
  if (!hit) return
  ring.position.copy(hit.point)
  ring.quaternion.setFromUnitVectors(FORWARD, hit.face.normal)
  ring.scale.setScalar(worldRadius(hit.point))
  dot.position.copy(hit.point)
  twin.position.copy(hit.point).setX(-hit.point.x)
  for (const d of [dot, twin]) d.scale.setScalar(5 * view.pixelSize(depthOf(d.position)))
}

const showSides = createCompass($('compass'), frame)
const lastView = new THREE.Matrix4()
let lastTime = performance.now(), lastDraw = 0
renderer.setAnimationLoop((time) => {
  const seconds = Math.min(0.1, Math.max(0, time - lastTime) / 1000)
  lastTime = time
  preview.tick()
  if (held.size) wake()
  // Descansando, só o pelo continua, com metade dos quadros.
  if (time > awakeUntil && !([...furs.values()].some((fur) => fur.moving) && time - lastDraw > 30)) return
  lastDraw = time
  walk(seconds)
  view.update(seconds)
  if (!camera.matrixWorld.equals(lastView)) wake() // a câmera ainda está deslizando
  lastView.copy(camera.matrixWorld)
  showSides(camera)
  for (const piece of model.pieces) {
    piece.sculpt.flush()
    furs.get(piece).update(piece === model.selected ? 1 : 0.5, clay)
  }
  gizmo.update()
  updateRing()
  showPen()
  renderer.render(scene, camera)
})
