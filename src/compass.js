// Cubo que mostra de que lado você está olhando. Tocar numa face vira a câmera pra ela.
import { Vector3 } from 'three'

const FACES = [
  ['Frente', [0, 0, 1], ''],
  ['Trás', [0, 0, -1], 'rotateY(180deg)'],
  ['Direita', [1, 0, 0], 'rotateY(90deg)'],
  ['Esquerda', [-1, 0, 0], 'rotateY(-90deg)'],
  ['Cima', [0, 1, 0], 'rotateX(90deg)'],
  ['Baixo', [0, -1, 0], 'rotateX(-90deg)'],
]

export function createCompass(element, onPick) {
  const cube = document.createElement('div')
  cube.className = 'cube'
  const faces = FACES.map(([name, side, turn]) => {
    const b = document.createElement('button')
    b.textContent = name
    b.title = `Ver: ${name.toLowerCase()}`
    b.style.transform = `${turn} translateZ(32px)`
    b.onclick = () => onPick(new Vector3(...side))
    cube.append(b)
    return { b, side: new Vector3(...side) }
  })
  element.append(cube)
  const look = new Vector3()
  let last = ''
  return (camera) => {
    // Giro da câmera ao contrário, com o eixo Y invertido (no CSS ele cresce pra baixo).
    const m = camera.matrixWorldInverse.elements
    const css = [m[0], -m[1], m[2], 0, -m[4], m[5], -m[6], 0, m[8], -m[9], m[10], 0, 0, 0, 0, 1]
    const transform = `matrix3d(${css.map((n) => n.toFixed(4)).join()})`
    if (transform === last) return
    last = transform
    cube.style.transform = transform
    look.setFromMatrixColumn(camera.matrixWorld, 2)
    const front = faces.reduce((a, f) => (f.side.dot(look) > a.side.dot(look) ? f : a))
    for (const f of faces) f.b.toggleAttribute('data-front', f === front)
  }
}
