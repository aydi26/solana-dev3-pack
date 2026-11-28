import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Fail a production build that has not been told where the orchestrator lives.
 *
 * Vite inlines `import.meta.env` at build time, so a missing variable is a
 * *build* defect, not a runtime one — and this is the only place it can be
 * caught while the failure is still cheap. A deploy that gets this far with no
 * URL has two bad options: bake in `http://localhost:8787`, which loads a page
 * whose faucet quietly talks to a machine that is not there, or throw at import
 * and serve a blank white page. Refusing to produce the bundle at all is the
 * third option, and the only one where the person who can fix it is the person
 * who sees the error.
 *
 * Development is exempt: `vite dev` and `--mode development` keep the localhost
 * default, because that is where the orchestrator actually runs.
 */
function assertDeployIsConfigured(mode: string, root: string): void {
  // Empty prefix so the check sees the real variable name and nothing is
  // silently filtered; `loadEnv` merges `.env` files with `process.env`, which
  // is how Vercel's dashboard variables arrive.
  const env = loadEnv(mode, root, "");
  if (env.VITE_LETHE_ORCHESTRATOR_URL?.trim()) return;

  throw new Error(
    "VITE_LETHE_ORCHESTRATOR_URL is not set, so this build is refused.\n\n" +
      "A production bundle has the orchestrator URL compiled into it. Without one " +
      "the faucet and the INTENT call have nowhere to go, and the failure would " +
      "surface to whoever opens the deployed link rather than to whoever deployed it.\n\n" +
      "Set it in the deploy environment (Vercel: Project -> Settings -> Environment " +
      "Variables) and redeploy. See docs/08-deploy.md.\n" +
      "For a deliberately orchestrator-less build, run `vite build --mode development`.",
  );
}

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
export default defineConfig(({ command, mode }) => {
  if (command === "build" && mode !== "development") {
    assertDeployIsConfigured(mode, dirname(fileURLToPath(import.meta.url)));
  }

  return {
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
           *
           * **No cycles between chunks.** A chunk that imports from a chunk that
           * imports it back is evaluated before its dependency is initialised,
           * and the production page dies at load with "Cannot access 'x' before
           * initialization" while `vite dev` — which does not chunk — works.
           * That shipped once: `vendor-misc` held `scheduler` (imported by
           * React) and a module importing `@solana/web3.js`, while web3 imported
           * its crypto back from `vendor-misc`. So `scheduler` lives with React,
           * and web3's dependency tree lives with web3.
           */
          manualChunks(id: string): string | undefined {
            if (!id.includes("node_modules")) return undefined;
            if (id.includes("/scheduler/")) return "vendor-react";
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
            // Mostly the crypto and encoding tree under @solana/web3.js. Kept in
            // web3's chunk rather than a `vendor-misc` of its own: split apart,
            // the two import each other (see above).
            return "vendor-web3";
          },
        },
      },
    },
  };
});
