// Pelo de mentirinha: milhares de fios desenhados pela placa de vídeo. Não vai pro STL.
import * as THREE from 'three'
import { FUR } from './remesh.js'

export const FUR_DEFAULTS = { length: 45, volume: 55, curl: 15, visible: true }
const SEGMENTS = 5
/** Quem pediu menos movimento no sistema fica com o pelo parado. */
const calm = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)') ?? { matches: true }

const strand = (() => {
  const position = [], index = []
  for (let i = 0; i < SEGMENTS; i++) position.push(-1, i / SEGMENTS, 0, 1, i / SEGMENTS, 0)
  position.push(0, 1, 0)
  for (let i = 0; i < SEGMENTS - 1; i++) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2)
  index.push(SEGMENTS * 2 - 2, SEGMENTS * 2 - 1, SEGMENTS * 2)
  return { position: new THREE.Float32BufferAttribute(position, 3), index }
})()

const vertexShader = `
attribute vec3 root, up, way;
attribute vec4 tint;
attribute vec2 kind; // quantidade, sorteio
uniform float size, curl, thickness, dim, time;
uniform vec3 clay;
varying vec3 shade;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
vec3 along(float t, vec3 d, vec3 side, vec3 clump, float reach, float r) {
  vec3 p = up * (t * 0.62 - t * t * 0.3) + d * (t * 0.35 + t * t * 0.55);
  float wave = t * 9.0 + r * 40.0;
  p += (side * sin(wave) + up * cos(wave) * 0.5) * curl * 0.16 * t;
  // Brisa: uma onda lenta passa pela peça e mexe só as pontas.
  float breeze = sin(time * 1.3 + dot(root, vec3(2.1, 1.3, 1.7))) + 0.5 * sin(time * 2.9 + r * 6.28 + root.y * 4.0);
  p += (side * 0.7 + d * 0.3) * breeze * 0.07 * t * t;
  return root + p * reach + clump * t * t * 0.7;
}
void main() {
  float r = kind.y;
  float r2 = fract(r * 57.31), r3 = fract(r * 131.7);
  float reach = size * kind.x * (0.65 + 0.7 * r2);
  vec3 d = way - up * dot(way, up);
  d = length(d) > 0.05 ? normalize(d) : normalize(cross(up, vec3(0.3, 0.2, 1.0)));
  vec3 side = cross(up, d);
  d = normalize(d + side * (r3 - 0.5) * 0.7);
  // Fios vizinhos se juntam nas pontas e formam mechas.
  float cell = 0.075;
  vec3 home = floor(root / cell);
  vec3 middle = (home + 0.25 + 0.5 * vec3(hash(home), hash(home + 7.0), hash(home + 13.0))) * cell;
  vec3 clump = middle - root;
  clump = (clump - up * dot(clump, up)) * min(1.0, reach / 0.12);

  float t = position.y;
  vec4 here = modelViewMatrix * vec4(along(t, d, side, clump, reach, r), 1.0);
  vec4 next = modelViewMatrix * vec4(along(t + 0.06, d, side, clump, reach, r), 1.0);
  vec3 tangent = normalize(next.xyz - here.xyz);
  vec3 wide = normalize(cross(tangent, normalize(here.xyz)));
  here.xyz += wide * position.x * thickness * (0.7 + 0.6 * r3) * (1.0 - t * 0.85);
  gl_Position = projectionMatrix * here;

  vec3 n = normalize(normalMatrix * up);
  vec3 a = normalize(vec3(-3.0, 3.5, 2.0)), b = normalize(vec3(4.0, -0.5, 2.5));
  float la = max(0.0, dot(n, a) * 0.75 + 0.25) * mix(0.75, 1.1, sqrt(1.0 - pow(dot(tangent, a), 2.0)));
  float lb = max(0.0, dot(n, b) * 0.75 + 0.25);
  vec3 color = mix(clay, pow(tint.rgb, vec3(2.2)), tint.a);
  vec3 lit = color * (vec3(1.0, 0.95, 0.88) * la * 0.68 + vec3(0.72, 0.77, 0.86) * lb * 0.34 + 0.2);
  shade = lit * mix(0.42, 1.08, smoothstep(0.0, 0.75, t)) * (0.82 + 0.36 * r2) * dim;
}`

const fragmentShader = `
varying vec3 shade;
void main() {
  gl_FragColor = vec4(shade, 1.0);
  #include <colorspace_fragment>
}`

export class FurVisual {
  constructor(sculpt, settings) {
    this.sculpt = sculpt
    this.settings = settings
    this.material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      side: THREE.DoubleSide,
      uniforms: { size: { value: 0 }, curl: { value: 0 }, thickness: { value: 0.005 }, dim: { value: 1 }, time: { value: 0 }, clay: { value: new THREE.Color('#ffffff') } },
    })
    this.object = new THREE.Mesh(new THREE.InstancedBufferGeometry(), this.material)
    this.object.frustumCulled = false
    this.object.raycast = () => {}
    this.object.visible = false
    this.shape = this.look = -1
    this.key = ''
  }

  dispose() {
    this.object.geometry.dispose()
    this.material.dispose()
  }

  /** Escolhe onde nasce cada fio: mais fios onde o triângulo é maior. */
  #plant(count) {
    const { positions: p, index } = this.sculpt
    const sums = new Float64Array(index.length / 3)
    let total = 0
    for (let t = 0; t < sums.length; t++) {
      const a = index[t * 3] * 3, b = index[t * 3 + 1] * 3, c = index[t * 3 + 2] * 3
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
      total += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
      sums[t] = total
    }
    let seed = 12345
    const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647)
    this.corners = new Uint32Array(count * 3)
    this.shares = new Float32Array(count * 2)
    this.luck = new Float32Array(count)
    let t = 0
    for (let i = 0; i < count; i++) {
      // Sorteio em ordem crescente: percorre a lista de triângulos uma vez só.
      const goal = ((i + random()) / count) * total
      while (t < sums.length - 1 && sums[t] < goal) t++
      for (let k = 0; k < 3; k++) this.corners[i * 3 + k] = index[t * 3 + k]
      let u = random(), v = random()
      if (u + v > 1) {
        u = 1 - u
        v = 1 - v
      }
      this.shares[i * 2] = u
      this.shares[i * 2 + 1] = v
      this.luck[i] = random()
    }
    this.count = count
    const g = new THREE.InstancedBufferGeometry()
    g.setAttribute('position', strand.position)
    g.setIndex(strand.index)
    const make = (name, size) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(count * size), size)
      a.setUsage(THREE.DynamicDrawUsage)
      g.setAttribute(name, a)
    }
    make('root', 3); make('up', 3); make('way', 3); make('tint', 4); make('kind', 2)
    this.object.geometry.dispose()
    this.object.geometry = g
  }

  /** O pelo está na tela e balançando. */
  get moving() {
    return this.object.visible && this.object.geometry.instanceCount > 0 && !calm.matches
  }

  /** Chamar a cada quadro; só trabalha se algo mudou. dim escurece peças não escolhidas. */
  update(dim, clay) {
    const { sculpt, settings, object } = this
    object.visible = !!sculpt.fur && settings.visible
    if (!object.visible) return
    const u = this.material.uniforms
    u.size.value = 0.03 + (settings.length / 100) * 0.5
    u.curl.value = settings.curl / 100
    u.thickness.value = 0.0075 - settings.volume * 0.00003
    u.dim.value = dim
    if (!calm.matches) u.time.value = (performance.now() / 1000) % 3600
    if (clay) u.clay.value.set(clay)
    const strands = Math.round(25000 + settings.volume * 1500)
    const key = `${sculpt.meshId}/${strands}`
    if (key !== this.key) {
      this.#plant(strands)
      this.key = key
      this.shape = -1
    }
    if (this.shape === sculpt.shapeVersion && this.look === sculpt.furVersion) return
    this.shape = sculpt.shapeVersion
    this.look = sculpt.furVersion
    this.#place()
  }

  /** Leva os fios pra onde a massinha está agora. */
  #place() {
    const { positions: p, normals: n, fur } = this.sculpt
    const { corners, shares, luck, count } = this
    const g = this.object.geometry
    const { root, up, way, tint, kind } = g.attributes
    let o = 0
    for (let i = 0; i < count; i++) {
      const a = corners[i * 3], b = corners[i * 3 + 1], c = corners[i * 3 + 2]
      const wb = shares[i * 2], wc = shares[i * 2 + 1], wa = 1 - wb - wc
      const fa = a * FUR, fb = b * FUR, fc = c * FUR
      const amount = fur[fa] * wa + fur[fb] * wb + fur[fc] * wc
      if (amount < 0.03) continue
      const o3 = o * 3
      for (let k = 0; k < 3; k++) {
        root.array[o3 + k] = p[a * 3 + k] * wa + p[b * 3 + k] * wb + p[c * 3 + k] * wc
        up.array[o3 + k] = n[a * 3 + k] * wa + n[b * 3 + k] * wb + n[c * 3 + k] * wc
        way.array[o3 + k] = fur[fa + 1 + k] * wa + fur[fb + 1 + k] * wb + fur[fc + 1 + k] * wc
      }
      for (let k = 0; k < 4; k++) tint.array[o * 4 + k] = fur[fa + 4 + k] * wa + fur[fb + 4 + k] * wb + fur[fc + 4 + k] * wc
      kind.array[o * 2] = amount
      kind.array[o * 2 + 1] = luck[i]
      o++
    }
    g.instanceCount = o
    for (const attribute of [root, up, way, tint, kind]) attribute.needsUpdate = true
  }
}

/** Faz o material mostrar a pintura da peça. Devolve o controle de brilho da tinta. */
export function showPaint(material) {
  const dim = { value: 1 }
  material.onBeforeCompile = (shader) => {
    shader.uniforms.paintDim = dim
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 skin;\nvarying vec4 vSkin;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSkin = skin;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float paintDim;\nvarying vec4 vSkin;')
      .replace('#include <color_fragment>', 'diffuseColor.rgb = mix(diffuseColor.rgb, pow(max(vSkin.rgb, 0.0), vec3(2.2)) * paintDim, clamp(vSkin.a, 0.0, 1.0));\n#include <color_fragment>')
  }
  return dim
}
