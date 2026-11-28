/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** `devnet` only for now. Mainnet is out of scope — there is no switcher. */
  readonly VITE_LETHE_NETWORK?: string;
  /** Set to `false` to deliberately run on the PUBLIC cluster. The UI will shout. */
  readonly VITE_LETHE_PRIVATE_CLUSTER?: string;
  /** Base URL of the Lethe orchestrator, e.g. `https://orchestrator.example`. */
  readonly VITE_LETHE_ORCHESTRATOR_URL?: string;
  /** Solana RPC endpoint for the wallet adapter. */
  readonly VITE_SOLANA_RPC_URL?: string;
  /** Ceiling on a single transfer, in whole USDC. Defaults to `10`. */
  readonly VITE_LETHE_MAX_AMOUNT_USDC?: string;
  /** `cctp` (default) or `filler`. Must match the orchestrator's LETHE_SETTLEMENT. */
  readonly VITE_LETHE_SETTLEMENT?: string;
  /** Filler route: the filler's flat fee in whole USDC. Mirrors LETHE_FILLER_FEE_USDC. */
  readonly VITE_LETHE_FILLER_FEE_USDC?: string;
  readonly VITE_LETHE_FILLER_DIRECT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module "*.svg" {
  const src: string;
  export default src;
}

declare module "*.png" {
  const src: string;
  export default src;
}

declare module "*.webp" {
  const src: string;
  export default src;
}

// The ported visual components stay plain JSX, copied across so their
// animation code remains identical to the design they came from. `allowJs`
// in tsconfig.json lets the TypeScript entry points import them directly.
