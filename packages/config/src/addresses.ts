/**
 * Verified external constants.
 *
 * EVERY value in this file carries a source. If you need a constant that is not
 * here, find the authoritative page, add it to docs/06-external-references.md,
 * then add it here with a `@source` comment. Never inline a magic address.
 *
 * Confidence levels:
 *   VERIFIED  — read directly from the vendor's own documentation or on-chain.
 *   UNVERIFIED — plausible but not yet confirmed against a primary source.
 *                Must be re-checked before any mainnet run. See the ❓ entries
 *                in docs/03-open-questions.md.
 */

// ---------------------------------------------------------------------------
// Networks
// ---------------------------------------------------------------------------

/**
 * A SilentRail network is a *triple*: a Solana cluster, a Circle environment,
 * and a Hyperliquid environment. They are selected together because mixing them
 * silently produces transfers that go nowhere.
 */
export type Network = "devnet" | "mainnet";

// ---------------------------------------------------------------------------
// Solana
// ---------------------------------------------------------------------------

/**
 * USDC mint addresses.
 *
 * @source https://developers.circle.com/stablecoins/usdc-contract-addresses
 * @confidence VERIFIED
 *
 * TRAP: the MagicBlock Private Payments API defaults `mint` to the MAINNET USDC
 * address even when `cluster` is `devnet`. Always pass the mint explicitly.
 * See CLAUDE.md "Known traps".
 */
export const USDC_MINT: Record<Network, string> = {
  mainnet: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  devnet: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
};

/** USDC has 6 decimals on every chain. One USDC = 1_000_000 base units. */
export const USDC_DECIMALS = 6;

/** Default public RPC endpoints. Rate-limited — do not demo on these. */
export const SOLANA_RPC_DEFAULT: Record<Network, string> = {
  mainnet: "https://api.mainnet-beta.solana.com",
  devnet: "https://api.devnet.solana.com",
};

// ---------------------------------------------------------------------------
// Circle CCTP V2
// ---------------------------------------------------------------------------

/**
 * CCTP domain identifiers. These are protocol-level chain IDs, unrelated to
 * EVM chain IDs, and they are the same on testnet and mainnet.
 *
 * @source https://developers.circle.com/cctp/references/solana-programs
 * @source https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore
 * @confidence VERIFIED
 */
export const CCTP_DOMAIN = {
  ETHEREUM: 0,
  ARBITRUM: 3,
  SOLANA: 5,
  /** HyperEVM. The HyperCore deposit lands here first, then the forwarder moves it. */
  HYPEREVM: 19,
} as const;

/**
 * Solana CCTP V2 program IDs. Identical on mainnet and devnet.
 *
 * @source https://developers.circle.com/cctp/references/solana-programs
 * @confidence VERIFIED
 */
export const CCTP_SOLANA_PROGRAMS = {
  MESSAGE_TRANSMITTER_V2: "CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC",
  TOKEN_MESSENGER_MINTER_V2: "CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe",
} as const;

/**
 * Circle Iris API — attestation and fee quotes.
 *
 * @source https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore
 * @confidence VERIFIED
 */
export const IRIS_API_URL: Record<Network, string> = {
  mainnet: "https://iris-api.circle.com",
  devnet: "https://iris-api-sandbox.circle.com",
};

/**
 * `CctpForwarder` on HyperEVM — the contract that receives the CCTP mint and
 * forwards it into HyperCore via `CoreDepositWallet`.
 *
 * CRITICAL: this address is used for BOTH `mintRecipient` and
 * `destinationCaller` in `depositForBurnWithHook`. Circle's documentation warns
 * verbatim that "incorrect values result in permanently stuck funds". The user's
 * HyperCore address never appears in those fields — it goes inside `hookData`.
 *
 * @source mainnet: Circle CCTP / Hyperliquid integration docs
 * @source testnet: https://developers.circle.com/cctp/howtos/transfer-usdc-from-arbitrum-to-hypercore
 * @confidence mainnet VERIFIED · testnet UNVERIFIED — re-read Circle's reference
 *             page and confirm on HyperEVM testnet explorer before any run.
 *             Tracked as OQ-3 in docs/03-open-questions.md.
 */
export const CCTP_FORWARDER_HYPEREVM: Record<Network, string> = {
  mainnet: "0xb21D281DEdb17AE5B501F6AA8256fe38C4e45757",
  devnet: "0x02e39ECb8368b41bF68FF99ff351aC9864e5E2a2",
};

/**
 * `minFinalityThreshold` values for `depositForBurnWithHook`.
 *
 * @source https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore
 * @confidence VERIFIED
 */
export const CCTP_FINALITY = {
  /** Fast Transfer — seconds, carries a protocol fee. What the demo uses. */
  FAST: 1000,
  /** Standard Transfer — hard finality, slower, no protocol fee. */
  STANDARD: 2000,
} as const;

/**
 * `hyperCoreDestinationDex` — which HyperCore balance the forwarder credits.
 *
 * @source https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore
 * @confidence VERIFIED
 */
export const HYPERCORE_DEX = {
  /** Perps balance. The protocol default when the field is 0. */
  PERPS: 0,
  /** Spot balance. uint32 max. */
  SPOT: 4_294_967_295,
} as const;

/**
 * The 24-byte magic prefix that tells `CctpForwarder` this hook is a HyperCore
 * forward instruction.
 *
 * @source https://developers.circle.com/cctp/howtos/transfer-usdc-from-solana-to-hypercore
 * @confidence VERIFIED
 */
export const CCTP_FORWARD_MAGIC = "cctp-forward";

// ---------------------------------------------------------------------------
// Hyperliquid
// ---------------------------------------------------------------------------

/**
 * Hyperliquid info API — used by PREFLIGHT to check that a HyperCore account
 * exists before we burn anything.
 *
 * @source https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api
 * @confidence VERIFIED
 */
export const HYPERLIQUID_API_URL: Record<Network, string> = {
  mainnet: "https://api.hyperliquid.xyz",
  devnet: "https://api.hyperliquid-testnet.xyz",
};

/**
 * One-time fee Hyperliquid charges to activate a brand-new HyperCore account,
 * in USDC base units (1 USDC).
 *
 * Charged by the Hyperliquid protocol, not by Circle, and not included in any
 * CCTP fee quote. A 1.00 USDC deposit to a fresh account therefore nets zero.
 *
 * @source https://developers.circle.com/cctp/concepts/cctp-on-hypercore
 * @confidence VERIFIED
 */
export const HYPERCORE_ACTIVATION_FEE = 1_000_000n;

/**
 * Hard cap Circle enforces on testnet HyperCore transfers, in USDC base units.
 *
 * @source https://developers.circle.com/cctp/concepts/cctp-on-hypercore
 * @confidence VERIFIED
 */
export const HYPERCORE_TESTNET_MAX = 1_000_000_000n;

/**
 * Minimum amount worth sending through the whole flow, in USDC base units.
 *
 * Not a protocol limit — a product one. Below this the fee stack eats most of
 * the transfer and the user gets a bad surprise:
 *
 *   3 × 0.2  gasless relay (shield, hop, unshield)   = 0.600
 *   ~0.237   CCTP protocol + forwarding              = 0.237
 *   1.0      Hyperliquid activation (new accounts)   = 1.000
 *   -------------------------------------------------------
 *                                                     ~1.837 USDC floor
 *
 * 5 USDC leaves a visible, sensible remainder after all of it. `buildBridgePlan`
 * already refuses a transfer that would credit zero; this stops the merely
 * pointless ones earlier, with a clearer message.
 *
 * @confidence product decision, not a vendor constant
 */
export const MIN_FLOW_AMOUNT = 5_000_000n;

// ---------------------------------------------------------------------------
// MagicBlock Private Payments
// ---------------------------------------------------------------------------

/**
 * @source https://docs.magicblock.gg/pages/private-ephemeral-rollups-pers/api-reference/per/deposit
 * @confidence VERIFIED
 */
export const MAGICBLOCK_PAYMENTS_URL = "https://payments.magicblock.app";

/**
 * MagicBlock cluster identifiers.
 *
 * TRAP: `devnet` and `mainnet` run on a PUBLIC ephemeral rollup. Only the
 * `-private` variants execute inside the Intel TDX Private Ephemeral Rollup.
 * Using the wrong one is a silent privacy downgrade, not an error.
 *
 * @source https://docs.magicblock.gg/pages/ephemeral-spl-token/private-payments
 * @confidence VERIFIED
 */
export const MAGICBLOCK_CLUSTER: Record<Network, { public: string; private: string }> = {
  mainnet: { public: "mainnet", private: "mainnet-private" },
  devnet: { public: "devnet", private: "devnet-private" },
};

/**
 * Known MagicBlock fee components. Used for pre-flight cost estimates shown to
 * the user before they commit to a flow.
 *
 * @source https://docs.magicblock.gg/pages/ephemeral-spl-token/private-payments
 * @confidence VERIFIED (documented) · the SOL setup charges are approximate and
 *             worth re-measuring in spike 01.
 */
export const MAGICBLOCK_FEES = {
  /** Privacy fee on private base→base transfers: 0.1%, charged in tokens. */
  PRIVACY_FEE_BPS: 10,
  /** Flat relay fee when `gasless: true`, in USDC base units (0.2 USDC). */
  GASLESS_RELAY_FEE: 200_000n,
  /** Minimum transfer amount required for gasless mode, in base units (0.5 USDC). */
  GASLESS_MIN_AMOUNT: 500_000n,
  /** Approximate per-transfer setup charge in lamports. */
  SETUP_LAMPORTS: {
    mainnet: 2_040_000n,
    devnet: 4_540_000n,
  },
} as const;
