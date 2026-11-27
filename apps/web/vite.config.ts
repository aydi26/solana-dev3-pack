import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Vite config for the Lethe demo UI.
 *
 * `global: "globalThis"` and the explicit `buffer` alias exist because
 * `@solana/web3.js` v1 and the wallet adapters were written against Node
 * globals. Without them the bundle throws `global is not defined` the moment a
 * wallet connects.
 *
 * There is deliberately no analytics, error-reporting, or source-map-upload
 * plugin here. See apps/web/README.md — a privacy product must not phone home.
 */
export default defineConfig({
  plugins: [react()],
  define: {
    global: "globalThis",
  },
  resolve: {
    alias: {
      buffer: "buffer",
    },
  },
  optimizeDeps: {
    esbuildOptions: {
      define: { global: "globalThis" },
    },
  },
  build: {
    target: "es2022",
    // Source maps would be fine locally, but shipping them alongside a static
    // deploy is free information for an observer. Off by default.
    sourcemap: false,
  },
});
