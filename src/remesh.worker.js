import { remesh } from './remesh.js'

self.onmessage = ({ data }) => {
  try {
    const mesh = remesh(data.mesh, data.target)
    self.postMessage({ mesh }, [mesh.positions.buffer, mesh.index.buffer, mesh.mask.buffer])
  } catch (error) {
    self.postMessage({ error: String(error) })
  }
}
