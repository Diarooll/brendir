import '@fontsource-variable/nunito'
import './style.css'
import * as THREE from 'three'
import { acceleratedRaycast } from 'three-mesh-bvh'
import { FreeCamera } from './camera.js'
import { createFloor } from './floor.js'
import { packProject, unpackProject } from './project.js'
import RemeshWorker from './remesh.worker.js?worker&inline'
import { buildSphere, oppositeOf, SculptMesh } from './sculpt.js'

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

const sculpt = new SculptMesh(buildSphere(7))
const mesh = new THREE.Mesh(
  sculpt.geometry,
  new THREE.MeshStandardMaterial({ color: '#c9b8a8', roughness: 0.72, vertexColors: true }),
)
mesh.raycast = acceleratedRaycast
mesh.frustumCulled = false
scene.add(mesh)

const floor = createFloor()
scene.add(floor)
let floorHeight = 0
function measureFloor() {
  const box = sculpt.bvh.getBoundingBox(new THREE.Box3())
  floorHeight = box.min.y - 0.002
}
measureFloor()
floor.position.y = floorHeight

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
}
const SIMPLE = ['pull', 'push', 'smooth', 'grab', 'inflate']
const DETAIL = { low: 50000, medium: 150000, high: 350000 }
const state = { brush: 'pull', size: 60, strength: 50, symmetry: true, mode: 'simple', detail: 'medium', maskErase: false }
let stroke = null // { id, brush, x, y, pressure, grab? }
let hover = null
let pen = null
let busy = false
let unsaved = false
let stretched = false // a malha precisa ser refeita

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
  return raycaster.intersectObject(mesh)[0] ?? null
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

function dabAt(x, y, pressure) {
  const hit = pick(x, y)
  if (!hit) return
  const force = (state.strength / 50) * Math.pow(pressure, 1.4)
  const limited = ['smooth', 'mask', 'unmask'].includes(stroke.brush)
  sculpt.dab(stroke.brush, target(hit), limited ? Math.min(1, force * 2.2) : force * 1.6)
}

function brushFor(e) {
  let brush = state.brush === 'mask' && state.maskErase ? 'unmask' : state.brush
  if (e.altKey || e.button === 5) brush = oppositeOf(brush) // Alt ou borracha da caneta
  return brush
}

function startStroke(e, hit) {
  stroke = { id: e.pointerId, brush: brushFor(e), x: e.clientX, y: e.clientY, pressure: pressureOf(e) }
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
  if (point) sculpt.moveGrab(point.sub(start))
}

function finishStroke() {
  stroke = null
  const result = sculpt.endStroke()
  if (result.changed) afterChange()
  if (result.stretched) setStretched(true)
}

function afterChange() {
  setUnsaved(true)
  measureFloor()
  refreshHistory()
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
  if (stroke || busy) return
  canvas.setPointerCapture(e.pointerId)
  if (e.pointerType === 'touch') {
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    return
  }
  if (drag) return
  const sculpting = (e.button === 0 || e.button === 5) && !e.shiftKey && !e.ctrlKey && !e.metaKey
  const hit = sculpting && pick(e.clientX, e.clientY)
  if (hit) startStroke(e, hit)
  else drag = { id: e.pointerId, action: e.button === 1 || e.shiftKey ? 'pan' : 'rotate', x: e.clientX, y: e.clientY }
})

canvas.addEventListener('pointermove', (e) => {
  readPen(e)
  if (e.pointerType === 'touch') return moveFinger(e)
  hover = { x: e.clientX, y: e.clientY }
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
  if (!finger) return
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

// "Girar" e "Mover": segure o botão e arraste. Serve quando o modelo ocupa a tela toda.
for (const button of document.querySelectorAll('[data-camera]')) {
  button.addEventListener('pointerdown', (e) => {
    if (stroke || drag) return
    button.setPointerCapture(e.pointerId)
    drag = { id: e.pointerId, action: button.dataset.camera, x: e.clientX, y: e.clientY }
  })
  button.addEventListener('pointermove', (e) => { if (drag?.id === e.pointerId) moveCamera(e) })
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(type, release)
}

// ---------- refazer a malha ----------
const worker = new RemeshWorker()
function remesh() {
  if (busy || stroke) return
  setBusy('Refazendo a malha…')
  const { positions, index, mask } = sculpt.data
  const done = (data) => {
    setBusy(null)
    if (data?.mesh) {
      sculpt.replace(data.mesh)
      setStretched(false)
      afterChange()
      toast('Malha refeita. Pode continuar esculpindo.')
    } else toast('Não deu pra refazer a malha. Seu modelo continua igual.')
  }
  worker.onmessage = (e) => done(e.data)
  worker.onerror = () => done(null)
  worker.postMessage({
    mesh: { positions, index, mask },
    target: DETAIL[state.mode === 'simple' ? 'medium' : state.detail],
  })
}
function setBusy(text) {
  busy = !!text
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
  if (!desktop || busy || stroke) return false
  setBusy('Salvando…')
  try {
    const bytes = await packProject(sculpt.data)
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
function show(model) {
  sculpt.load(model)
  setStretched(false)
  measureFloor()
  floor.position.y = floorHeight
  view.reset()
  refreshHistory()
  setUnsaved(false)
}
async function open() {
  if (!desktop || busy || stroke || !(await mayDiscard())) return
  try {
    const file = await desktop.open()
    if (!file) return
    const model = await unpackProject(file.bytes)
    await desktop.accept()
    show(model)
    toast(`${file.name} aberto`)
  } catch (error) {
    toast(error.message.startsWith('Este') ? error.message : 'Não deu pra abrir esse arquivo.')
  }
}
async function create() {
  if (busy || stroke || !(await mayDiscard())) return
  await desktop?.forget()
  show(buildSphere(7))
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
  $('strength').disabled = brush === 'grab'
}
function showHint() {
  $('hint').textContent = stretched
    ? 'A forma esticou bastante. Toque em "Refazer malha" pra recuperar o detalhe.'
    : HINTS[state.brush]
}
function setStretched(value) {
  stretched = value
  $('remesh').toggleAttribute('data-hint', value)
  showHint()
}
function setMode(mode) {
  state.mode = mode
  localStorage.setItem('mode', mode)
  document.body.dataset.mode = mode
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
  $('undo').disabled = !sculpt.undoStack.length
  $('redo').disabled = !sculpt.redoStack.length
}
function history(step) {
  if (busy || !sculpt[step]()) return
  setStretched(false)
  afterChange()
}
function changeMask(fn) {
  if (!busy && sculpt.changeMask(fn)?.changed) afterChange()
}
let toastTimer
function toast(text) {
  $('toast').textContent = text
  $('toast').dataset.show = 'true'
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => delete $('toast').dataset.show, 3500)
}

for (const b of document.querySelectorAll('[data-brush]')) b.onclick = () => setBrush(b.dataset.brush)
for (const b of document.querySelectorAll('[data-set-mode]')) b.onclick = () => setMode(b.dataset.setMode)
for (const key of ['size', 'strength']) $(key).oninput = (e) => setSlider(key, e.target.value)
$('symmetry').onclick = () => setSymmetry(!state.symmetry)
$('undo').onclick = () => history('undo')
$('redo').onclick = () => history('redo')
$('zoom-in').onclick = () => view.zoom(0.82)
$('zoom-out').onclick = () => view.zoom(1.22)
$('center').onclick = () => view.reset()
$('remesh').onclick = remesh
$('detail').onchange = (e) => (state.detail = e.target.value)
$('mask-paint').onclick = () => setMaskErase(false)
$('mask-erase').onclick = () => setMaskErase(true)
$('mask-invert').onclick = () => changeMask((x) => 1 - x)
$('mask-clear').onclick = () => changeMask(() => 0)
$('new').onclick = create
$('open').onclick = open
$('save').onclick = save
if (!desktop) $('open').hidden = $('save').hidden = true

addEventListener('keydown', (e) => {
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
  if (brush) setBrush(brush)
  if (key === '[') setSlider('size', state.size - 8)
  if (key === ']') setSlider('size', state.size + 8)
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
refreshHistory()

// ---------- desenho na tela ----------
new ResizeObserver(() => {
  const { clientWidth: w, clientHeight: h } = canvas
  if (!w || !h) return
  renderer.setSize(w, h, false)
  view.resize()
}).observe(canvas)

const FORWARD = new THREE.Vector3(0, 0, 1)
function updateRing() {
  const hit = hover && !drag && !stroke?.grab && pick(hover.x, hover.y)
  ring.visible = !!hit
  canvas.style.cursor = hit ? 'none' : drag || stroke?.grab ? 'grabbing' : 'grab'
  if (!hit) return
  ring.position.copy(hit.point)
  ring.quaternion.setFromUnitVectors(FORWARD, hit.face.normal)
  ring.scale.setScalar(worldRadius(hit.point))
}

renderer.setAnimationLoop(() => {
  sculpt.flush()
  updateRing()
  showPen()
  floor.position.y += (floorHeight - floor.position.y) * 0.2
  renderer.render(scene, camera)
})
