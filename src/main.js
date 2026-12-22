import '@fontsource-variable/nunito'
import './style.css'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { acceleratedRaycast } from 'three-mesh-bvh'
import { buildSphere, SculptMesh } from './sculpt.js'

const $ = (id) => document.getElementById(id)
const canvas = $('stage')

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
renderer.setPixelRatio(Math.min(devicePixelRatio, 2))

const scene = new THREE.Scene()
scene.background = new THREE.Color('#26272b')
const camera = new THREE.PerspectiveCamera(35, 1, 0.05, 50)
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
  new THREE.MeshStandardMaterial({ color: '#c9b8a8', roughness: 0.72 }),
)
mesh.raycast = acceleratedRaycast
mesh.frustumCulled = false
scene.add(mesh)

const ring = new THREE.LineLoop(
  new THREE.BufferGeometry().setFromPoints(
    Array.from({ length: 64 }, (_, i) => {
      const a = (i / 64) * Math.PI * 2
      return new THREE.Vector3(Math.cos(a), Math.sin(a), 0)
    }),
  ),
  new THREE.LineBasicMaterial({ color: '#ffd9bd', depthTest: false, transparent: true, opacity: 0.9 }),
)
ring.renderOrder = 1
ring.visible = false
scene.add(ring)

// ---------- estado ----------
const state = { brush: 'pull', size: 60, strength: 50, symmetry: true }
let stroke = null // { id, x, y, pressure }
let hover = null // { x, y }
let pen = null // última leitura da caneta

// ---------- escultura ----------
const raycaster = new THREE.Raycaster()
raycaster.firstHitOnly = true
const ndc = new THREE.Vector2()

function pick(x, y) {
  const r = canvas.getBoundingClientRect()
  ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1)
  raycaster.setFromCamera(ndc, camera)
  return raycaster.intersectObject(mesh)[0] ?? null
}

/** Tamanho do pincel na tela (px) convertido pro tamanho no modelo. */
function worldRadius(point) {
  const depth = -point.clone().applyMatrix4(camera.matrixWorldInverse).z
  return (state.size * 2 * depth * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / canvas.clientHeight
}

// O mouse não tem pressão, então usa um valor fixo no meio.
const pressureOf = (e) => (e.pointerType === 'pen' ? e.pressure : 0.5)

function dabAt(x, y, pressure) {
  const hit = pick(x, y)
  if (!hit) return
  const force = (state.strength / 50) * Math.pow(pressure, 1.4)
  const strength = state.brush === 'smooth' ? Math.min(1, force * 2.2) : force * 1.6
  sculpt.dab(state.brush, hit.point, worldRadius(hit.point), strength, state.symmetry)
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

// Registrado antes do OrbitControls: quem toca no modelo esculpe, quem toca fora gira.
canvas.addEventListener('pointerdown', (e) => {
  readPen(e)
  if (stroke) return
  const sculpting = e.button === 0 && e.pointerType !== 'touch' && !e.ctrlKey && !e.metaKey && !e.shiftKey && pick(e.clientX, e.clientY)
  controls.enabled = !sculpting
  if (!sculpting) return
  canvas.setPointerCapture(e.pointerId)
  stroke = { id: e.pointerId, x: e.clientX, y: e.clientY, pressure: pressureOf(e) }
  sculpt.beginStroke()
  dabAt(stroke.x, stroke.y, stroke.pressure)
}, true)

canvas.addEventListener('pointermove', (e) => {
  readPen(e)
  hover = e.pointerType === 'touch' ? null : { x: e.clientX, y: e.clientY }
  if (stroke?.id !== e.pointerId) return
  // A caneta manda mais pontos do que a tela mostra; usar todos deixa o traço liso.
  const points = e.getCoalescedEvents?.() ?? []
  for (const point of points.length ? points : [e]) continueStroke(point)
})

function finishStroke(e) {
  if (stroke?.id !== e.pointerId) return
  stroke = null
  sculpt.endStroke()
  controls.enabled = true
  refreshHistory()
}
canvas.addEventListener('pointerup', finishStroke)
canvas.addEventListener('pointercancel', finishStroke)
canvas.addEventListener('lostpointercapture', finishStroke)
canvas.addEventListener('pointerleave', () => (hover = null))

// ---------- câmera ----------
const controls = new OrbitControls(camera, canvas)
controls.enableDamping = true
controls.dampingFactor = 0.12
controls.minDistance = 1.6
controls.maxDistance = 14
controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE }

function resetView() {
  controls.target.set(0, 0, 0)
  camera.position.set(0, 0.5, 5)
  controls.update()
}
function zoom(factor) {
  const offset = camera.position.clone().sub(controls.target)
  offset.setLength(THREE.MathUtils.clamp(offset.length() * factor, controls.minDistance, controls.maxDistance))
  camera.position.copy(controls.target).add(offset)
}
resetView()

// ---------- interface ----------
function setBrush(brush) {
  state.brush = brush
  for (const b of document.querySelectorAll('[data-brush]')) b.setAttribute('aria-pressed', b.dataset.brush === brush)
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
function refreshHistory() {
  $('undo').disabled = !sculpt.undoStack.length
  $('redo').disabled = !sculpt.redoStack.length
}
const undo = () => { sculpt.undo(); refreshHistory() }
const redo = () => { sculpt.redo(); refreshHistory() }

for (const b of document.querySelectorAll('[data-brush]')) b.onclick = () => setBrush(b.dataset.brush)
for (const key of ['size', 'strength']) $(key).oninput = (e) => setSlider(key, e.target.value)
$('symmetry').onclick = () => setSymmetry(!state.symmetry)
$('undo').onclick = undo
$('redo').onclick = redo
$('zoom-in').onclick = () => zoom(0.82)
$('zoom-out').onclick = () => zoom(1.22)
$('center').onclick = resetView

addEventListener('keydown', (e) => {
  const key = e.key.toLowerCase()
  if (e.ctrlKey || e.metaKey) {
    if (key === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo() }
    if (key === 'y') { e.preventDefault(); redo() }
    return
  }
  if (key === '1') setBrush('pull')
  if (key === '2') setBrush('push')
  if (key === '3') setBrush('smooth')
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

setBrush('pull')
setSlider('size', state.size)
setSlider('strength', state.strength)
setSymmetry(true)
refreshHistory()

// ---------- desenho na tela ----------
new ResizeObserver(() => {
  const { clientWidth: w, clientHeight: h } = canvas
  if (!w || !h) return
  renderer.setSize(w, h, false)
  camera.aspect = w / h
  camera.updateProjectionMatrix()
}).observe(canvas)

const FORWARD = new THREE.Vector3(0, 0, 1)
function updateRing() {
  const hit = hover && pick(hover.x, hover.y)
  ring.visible = !!hit
  canvas.style.cursor = hit ? 'none' : 'grab'
  if (!hit) return
  ring.position.copy(hit.point)
  ring.quaternion.setFromUnitVectors(FORWARD, hit.face.normal)
  ring.scale.setScalar(worldRadius(hit.point))
}

renderer.setAnimationLoop(() => {
  controls.update()
  camera.updateMatrixWorld()
  sculpt.flush()
  updateRing()
  showPen()
  renderer.render(scene, camera)
})
