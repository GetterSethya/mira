import { fileURLToPath, URL } from "node:url"

import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  base: "./",
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url))
    }
  },
  worker: {
    format: "es"
  },
  // PGlite resolves its WASM and data files relative to its own chunk. Keep the
  // package unbundled in dev so those relative URLs stay on the real package
  // path; the postbuild copies the same files next to the built chunk.
  optimizeDeps: {
    exclude: ["@electric-sql/pglite", "@effect/sql-pglite"]
  },
  build: {
    target: "es2022",
    sourcemap: true,
    manifest: true,
    rollupOptions: {
      external: ["node:module"]
    }
  }
})
