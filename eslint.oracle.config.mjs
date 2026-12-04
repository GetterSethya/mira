import oracles from "@tanstack/eslint-plugin-oracles"
import parser from "@typescript-eslint/parser"

export default [
  {
    files: ["**/*.ts"],
    languageOptions: {
      parser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname
      }
    }
  },
  oracles.configs.recommended,
  oracles.configs.production,
  {
    ignores: [
      ...(oracles.configs.recommended.ignores ?? []),
      ...(oracles.configs.production.ignores ?? []),
      "**/dist/**",
      "**/node_modules/**"
    ]
  }
]
