import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const buildId = `${Date.now()}`

function musbookVersionPlugin(): Plugin {
  return {
    name: 'musbook-version',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ buildId }),
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), musbookVersionPlugin()],
  define: {
    __MUSBOOK_BUILD_ID__: JSON.stringify(buildId),
  },
  server: { host: '0.0.0.0', port: 5190, proxy: { '/api': 'http://localhost:8790' } },
})
