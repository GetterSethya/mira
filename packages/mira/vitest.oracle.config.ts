import { resolve } from "path"
import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: [
      "tests/app/*.oracle.ts",
      "tests/browser/*.oracle.ts",
      "tests/collection-service/*.oracle.ts",
      "tests/storage/*.oracle.ts"
    ],
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
  resolve: {
    alias: {
      "@": resolve(__dirname, "src"),
      "@tests": resolve(__dirname, "tests"),
    },
  },
})
