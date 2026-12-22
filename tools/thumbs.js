// Fotografa cada cabeça pronta pra galeria. Rodar com: npm run thumbs
import * as THREE from 'three'
import { FUR_DEFAULTS, FurVisual, showPaint } from '../src/fur.js'
import { buildHead, HEADS } from '../src/heads.js'
import { wearable } from '../src/hollow.js'
import { SculptMesh } from '../src/sculpt.js'

const SIZE = 320
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true })
renderer.setSize(SIZE, SIZE)
document.body.append(renderer.domElement)
const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50)
const light = (color, power, ...at) => {
  const l = new THREE.DirectionalLight(color, power)
  l.position.set(...at)
  camera.add(l, l.target)
}
light('#fff1e2', 2.0, -3, 3.5, 2)
light('#b9c4dc', 1.3, 4, -0.5, 2.5)

window.ids = Object.keys(HEADS)
window.shape = (id, withFur) => buildHead(id, withFur, 90000)
window.mask = (id, withFur) => wearable(buildHead(id, withFur, 90000), 90000)
window.photo = (id, withFur = true, turn = 0.5) => {
  const scene = new THREE.Scene()
  scene.add(camera, new THREE.HemisphereLight('#d9dce6', '#6a625e', 1.0))
  const sculpt = new SculptMesh(window.shape(id, withFur))
  const material = new THREE.MeshStandardMaterial({ color: '#e9e5df', roughness: 0.72, vertexColors: true })
  showPaint(material)
  scene.add(new THREE.Mesh(sculpt.geometry, material))
  const fur = new FurVisual(sculpt, { ...FUR_DEFAULTS, volume: 80 })
  fur.update(1, '#e9e5df')
  scene.add(fur.object)
  const box = new THREE.Box3().setFromBufferAttribute(sculpt.geometry.attributes.position)
  const center = box.getCenter(new THREE.Vector3())
  const size = box.getSize(new THREE.Vector3())
  const distance = Math.max(size.y, size.x) * 2.15 + 1.05
  camera.position.set(Math.sin(turn), 0.12, Math.cos(turn)).multiplyScalar(distance).add(center)
  camera.lookAt(center)
  renderer.render(scene, camera)
  return renderer.domElement.toDataURL('image/webp', 0.85)
}
