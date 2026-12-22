// Chão quadriculado com sombra suave embaixo do modelo: dá noção de profundidade.
import { Color, DoubleSide, Mesh, PlaneGeometry, ShaderMaterial } from 'three'

export function createFloor() {
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    uniforms: {
      line: { value: new Color('#8b8f99') },
      shadow: { value: 1 },
    },
    vertexShader: `
      varying vec2 place;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        place = world.xz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }`,
    fragmentShader: `
      uniform vec3 line;
      uniform float shadow;
      varying vec2 place;
      float grid(float size, float width) {
        vec2 p = place / size;
        vec2 w = fwidth(p);
        vec2 d = abs(fract(p - 0.5) - 0.5) / w;
        // Longe demais as linhas viram borrão, então somem aos poucos.
        float visible = 1.0 - smoothstep(0.25, 0.6, max(w.x, w.y));
        return (1.0 - smoothstep(width - 0.5, width + 0.5, min(d.x, d.y))) * visible;
      }
      void main() {
        float r = length(place);
        float fade = 1.0 - smoothstep(3.0, 13.0, r);
        float lines = max(grid(0.25, 0.6) * 0.22, grid(1.0, 0.9) * 0.6) * fade;
        float dark = 0.42 * exp(-r * r * 1.1) * shadow;
        float alpha = lines + dark * (1.0 - lines);
        gl_FragColor = vec4(line * lines / max(alpha, 0.0001), alpha);
        #include <colorspace_fragment>
      }`,
  })
  const floor = new Mesh(new PlaneGeometry(30, 30).rotateX(-Math.PI / 2), material)
  floor.renderOrder = 1
  return floor
}
