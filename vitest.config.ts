import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The example imports the package by its published name, as a reader's server would; the tests run it on the source.
  resolve: {
    alias: { "@jwcarman/a2ui-surface-schema": fileURLToPath(new URL("src/index.ts", import.meta.url)) },
  },
  test: {
    include: ["test/**/*.test.ts"],
    coverage: {
      provider: "v8",
      // lcov feeds SonarCloud; text-summary is the one-line view in the CI log.
      reporter: ["lcov", "text-summary"],
      include: ["src/**/*.ts"],
    },
  },
});
