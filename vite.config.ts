import preact from '@preact/preset-vite'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

// Read-aloud uses Hermes's own markdown-to-speech sanitizer so it matches the desktop app. A copy is
// vendored in src/vendor/; set HERMES_AGENT_DIR to a Hermes Agent checkout to build against upstream.
const upstream = process.env.HERMES_AGENT_DIR && resolve(process.env.HERMES_AGENT_DIR, 'apps/desktop/src/lib/speech-text.ts')
const speechText = upstream && existsSync(upstream) ? upstream : resolve(import.meta.dirname, 'src/vendor/speech-text.ts')

export default defineConfig({
  base: '/m/',
  plugins: [preact()],
  resolve: { alias: { '@hermes/speech-text': speechText } },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 600
  }
})
