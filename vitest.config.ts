import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 30_000,
    minWorkers: 1,
    maxWorkers: 4,
    include: ["test/**/*.test.ts"],
    exclude: [
      "node_modules/**",
      "dist/**",
      "src/vscode/**",
      "docs/**",
      "reference/**",
    ],
  },
});
