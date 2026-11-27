import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Unit tests only — they must run offline and deterministically.
    // Anything that touches a network lives in spikes/ and is never in CI.
    // See CONTRIBUTING.md §5.
    include: ["packages/**/src/**/*.test.ts", "apps/**/src/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "spikes/**"],
    environment: "node",
  },
});
