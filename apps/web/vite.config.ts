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
    rollupOptions: {
      output: {
        /**
         * Split the dependencies that dominate the bundle into named chunks.
         *
         * Two reasons, neither of them "because Rollup warned about 500 kB":
         *
         *   1. **Caching.** These never change between deploys; the app chunk
         *      changes on every commit. One 918 kB blob meant every redeploy
         *      during the hackathon re-downloaded all of Solana web3.js.
         *   2. **Attribution.** `pnpm build` now prints what each dependency
         *      costs. Without it, "the bundle grew by 80 kB" is unactionable.
         *      The numbers at the time of writing: wallets 107 kB, web3 89 kB
         *      plus 287 kB of its crypto dependencies, motion 131 kB, gsap
         *      71 kB, ogl 44 kB, React 139 kB.
         *
         * Named by what they are, so a regression names itself in CI output.
         */
        manualChunks(id: string): string | undefined {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("@solana/web3.js")) return "vendor-web3";
          if (
            id.includes("wallet-adapter") ||
            id.includes("wallet-standard") ||
            id.includes("solana-mobile")
          ) {
            return "vendor-wallets";
          }
          if (id.includes("gsap")) return "vendor-gsap";
          if (id.includes("/motion") || id.includes("framer-motion")) return "vendor-motion";
          if (id.includes("/ogl")) return "vendor-ogl";
          if (id.includes("react-router")) return "vendor-router";
          if (id.includes("/react-dom/") || id.includes("/react/")) return "vendor-react";
          // Mostly the crypto and encoding tree under @solana/web3.js.
          return "vendor-misc";
        },
      },
    },
  },
});
