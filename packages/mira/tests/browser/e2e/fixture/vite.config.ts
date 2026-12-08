import { fileURLToPath, URL } from "node:url"

import { defineConfig } from "vite"

const fixtureRoot = fileURLToPath(new URL(".", import.meta.url))
const miraDist = fileURLToPath(new URL("../../../../dist", import.meta.url))

export default defineConfig({
  root: fixtureRoot,
  base: "./",
  resolve: {
    alias: [
      { find: "@gettersethya/mira/browser/client", replacement: `${miraDist}/browser/client.js` },
      { find: "@gettersethya/mira/browser/pglite", replacement: `${miraDist}/browser/pglite.js` },
      {
        find: "@gettersethya/mira/browser/sqlite-wasm",
        replacement: `${miraDist}/browser/sqlite-wasm.js`
      },
      { find: "@gettersethya/mira/browser", replacement: `${miraDist}/browser/index.js` },
      { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) }
    ]
  },
  worker: {
    format: "es"
  },
  optimizeDeps: {
    exclude: ["@electric-sql/pglite", "@effect/sql-pglite"]
  },
  build: {
    target: "es2022",
    sourcemap: true,
    rollupOptions: {
      external: ["node:module"]
    }
  }
})
