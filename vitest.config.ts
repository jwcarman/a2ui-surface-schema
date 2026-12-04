import { defineConfig } from "vitest/config";

export default defineConfig({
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
