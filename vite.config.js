import { defineConfig } from 'vite'

// Caminhos relativos: o Electron abre o arquivo direto do disco.
export default defineConfig({ base: './', build: { chunkSizeWarningLimit: 1500 } })
