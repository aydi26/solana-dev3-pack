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
 * A Lethe network is a *triple*: a Solana cluster, a Circle environment,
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
 * See CONTEXT.md "Known traps".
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

/** Lamports in one SOL. The base unit, so this is an integer, not a float. */
export const LAMPORTS_PER_SOL = 1_000_000_000n;

/** SOL has 9 decimals. Display only — never do arithmetic on the decimal form. */
export const SOL_DECIMALS = 9;

/**
 * Base fee Solana charges per signature, in lamports.
 *
 * @source https://solana.com/docs/core/fees
 * @confidence VERIFIED
 */
export const SOLANA_SIGNATURE_FEE_LAMPORTS = 5_000n;

// ---------------------------------------------------------------------------
// SPL Token
// ---------------------------------------------------------------------------

/**
 * SPL Token and Associated Token Account program IDs. The same on every cluster.
 *
 * Present because the devnet faucet builds its two token instructions by hand
 * instead of pulling in `@solana/spl-token`. Two fixed byte layouts are not
 * worth a dependency in a repo that already hand-rolls `hookData`.
 *
 * @source https://spl.solana.com/token
 * @source https://github.com/solana-program/associated-token-account
 * @confidence VERIFIED
 */
export const SPL_TOKEN_PROGRAMS = {
  TOKEN: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  ASSOCIATED_TOKEN: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
} as const;

/**
 * Instruction discriminators — the first data byte of each instruction.
 *
 * `TransferChecked` rather than `Transfer` on purpose: it takes the mint and the
 * expected decimals as inputs and fails if either disagrees, so a transfer can
 * never silently move the wrong token.
 *
 * `CreateIdempotent` rather than `Create` on purpose: two users clicking the
 * faucet at the same moment must not make one of them fail on
 * "account already in use".
 *
 * @source https://github.com/solana-program/token — `TokenInstruction` enum
 * @source https://github.com/solana-program/associated-token-account —
 *         `AssociatedTokenAccountInstruction` enum
 * @confidence VERIFIED
 */
export const SPL_TOKEN_IX = {
  /** SPL Token `TransferChecked`. Data: `[12, amount u64 LE, decimals u8]`. */
  TRANSFER_CHECKED: 12,
  /** ATA program `CreateIdempotent`. Data: `[1]`. */
  ATA_CREATE_IDEMPOTENT: 1,
  /**
   * SPL Token `CloseAccount`. Data: `[9]`.
   *
   * Returns a token account's ~0.00204 SOL of rent to a destination of the
   * owner's choosing. The program refuses unless the balance is already zero,
   * which is the safety property `pnpm faucet:reclaim` leans on: close can only
   * ever follow a complete sweep, never replace one.
   */
  CLOSE_ACCOUNT: 9,
} as const;

/**
 * Size of an SPL token account in bytes. Fixed by the program's layout, and the
 * input to the rent-exemption calculation for a new ATA.
 *
 * @source https://spl.solana.com/token — `Account` layout
 * @confidence VERIFIED
 */
export const SPL_TOKEN_ACCOUNT_SIZE = 165;

/**
 * Rent-exempt minimum for a 165-byte SPL token account, in lamports
 * (0.00203928 SOL).
 *
 * Used for *estimates* only — "how many more claims can the treasury afford".
 * Anything that must be exact asks the RPC via
 * `getMinimumBalanceForRentExemption(SPL_TOKEN_ACCOUNT_SIZE)`.
 *
 * @source https://solana.com/docs/core/accounts#rent — derived from the rent
 *         formula at the default rate for `SPL_TOKEN_ACCOUNT_SIZE` bytes
 * @confidence VERIFIED on devnet and mainnet at the current rent rate; it moves
 *             if Solana ever changes `lamports_per_byte_year`.
 */
export const SPL_TOKEN_ACCOUNT_RENT_LAMPORTS = 2_039_280n;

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

// ---------------------------------------------------------------------------
// Devnet faucet
// ---------------------------------------------------------------------------

/**
 * Devnet faucet parameters. Implementation in `apps/orchestrator/src/faucet.ts`.
 *
 * ## Why a treasury and not a mint
 *
 * Circle holds the mint authority for devnet USDC, so **nothing in this repo can
 * mint it**. The faucet dispenses from a pre-funded *treasury wallet* that an
 * operator seeds by hand from https://faucet.circle.com, 20 USDC at a time with
 * a 2-hour cooldown per address. That refill rate, not the balance, is what
 * limits the faucet.
 *
 * ## Why the SOL leg is allowed to fail
 *
 * Solana's **public devnet RPC no longer serves airdrops**. Calling
 * `requestAirdrop` against `api.devnet.solana.com` returns HTTP 410, verbatim:
 * "The RPC faucet is closed on this cluster. Request test SOL at
 * https://faucet.solana.com". Only providers that opt in to distributing devnet
 * SOL from their own validators — Helius, QuickNode, Triton — answer it at all.
 *
 * So the faucet treats a refusal as a normal outcome and reports it rather than
 * failing the claim. See `LETHE_FAUCET_SOL_FALLBACK` for the switch that makes
 * the treasury send SOL itself.
 *
 * ## Devnet only
 *
 * Every number here describes play money. There is no mainnet counterpart and
 * the handler refuses to run on any network but `devnet`.
 *
 * @source https://faucet.circle.com — the only source of devnet USDC.
 *         "Developers can request 20 USDC on testnet every 2 hours, per
 *         address, and per blockchain." VERIFIED 2026-11-27.
 * @source https://solana.com/developers/guides/getstarted/solana-token-airdrop-and-faucets
 *         — "RPC Providers can opt in to distributing devnet SOL via their
 *         devnet Validators", listing Helius, QuickNode and Triton; and the
 *         standard airdrop "can be subject to rate limits". VERIFIED 2026-11-27.
 * @source the HTTP 410 body returned by `api.devnet.solana.com` itself.
 *         VERIFIED 2026-11-27 by direct call.
 * @source https://faucet.solana.com — web faucet, "maximum of 2 requests every
 *         8 hours", higher with a GitHub sign-in. VERIFIED 2026-11-27.
 */
export const FAUCET = {
  /**
   * SOL airdropped per claim, in lamports (0.1 SOL).
   *
   * Sized against the devnet fee stack rather than picked round: one MagicBlock
   * transfer costs ~0.00454 SOL of setup (`MAGICBLOCK_FEES.SETUP_LAMPORTS`),
   * so 0.1 SOL covers roughly 20 private transfers plus signature fees. Small
   * enough to stay far below any devnet per-request cap.
   *
   * @confidence product decision, not a vendor constant
   */
  SOL_LAMPORTS: 100_000_000n,

  /**
   * Skip the airdrop when the recipient already holds at least this much, in
   * lamports (0.05 SOL).
   *
   * Devnet's airdrop budget is rate-limited upstream and shared by everyone on
   * the cluster. Not spending it on a wallet that does not need it is what
   * keeps the faucet working for the wallets that do.
   *
   * @confidence product decision, not a vendor constant
   */
  SOL_SUFFICIENT_LAMPORTS: 50_000_000n,

  /**
   * USDC transferred per claim, in base units (10 USDC). Override with
   * `LETHE_FAUCET_USDC_AMOUNT`.
   *
   * Twice `MIN_FLOW_AMOUNT` plus headroom: two minimum test flows, or one with
   * the 1 USDC HyperCore activation fee and change. It used to be 25, which is
   * five times the minimum useful test — generous per claim and expensive per
   * pot, because the supply side is the binding constraint here, not the demand
   * side.
   *
   * Worth knowing what it costs to supply: Circle's faucet gives 20 USDC every
   * two hours, so **one claim is half a faucet request, about one hour of
   * cooldown.** A 500 USDC pot is 50 claims rather than 20.
   *
   * @confidence product decision, not a vendor constant
   */
  USDC_AMOUNT: 10_000_000n,

  /**
   * One claim per address per hour, in seconds.
   *
   * Long enough that nobody drains the treasury by holding down a button, short
   * enough that a developer debugging a flow is not locked out for the evening.
   *
   * @confidence product decision, not a vendor constant
   */
  COOLDOWN_SECONDS: 3_600,
} as const;

// ---------------------------------------------------------------------------
// Circle's testnet faucet API
// ---------------------------------------------------------------------------

/**
 * Circle's **authenticated** testnet faucet endpoint — the sanctioned way to
 * refill the treasury without a human visiting a web page every two hours.
 *
 * ```http
 * POST https://api.circle.com/v1/faucet/drips
 * Authorization: Bearer <PREFIX:ID:SECRET>
 * Content-Type: application/json
 *
 * { "address": "<base58>", "blockchain": "SOL-DEVNET", "usdc": true, "native": true }
 *
 * 204 No Content   success, empty body
 * 400              { "code": <int>, "message": "<string>" }
 * ```
 *
 * `native: true` also dispenses devnet SOL, which matters more than it sounds:
 * `requestAirdrop` against the public devnet RPC answers 410, so this endpoint
 * is the only programmatic source of *both* halves of a claim.
 *
 * ## The web faucet is not an alternative
 *
 * https://faucet.circle.com is captcha-gated. That captcha is an anti-abuse
 * control on a shared free resource, so nothing in this repository scrapes it,
 * automates it, or solves it. When this API is unavailable the top-up bot
 * reports and stops. There is no HTML fallback and there must never be one.
 *
 * ## The prerequisite
 *
 * Circle's own page says, verbatim: "Calling the /v1/faucet/drips API requires
 * upgrading to mainnet." The account-level upgrade is a real gate — see
 * `docs/06-external-references.md` for what it involves.
 *
 * @source https://developers.circle.com/api-reference/wallets/programmable-wallets/request-testnet-tokens
 *         — method, path, body schema, the `blockchain` enum (which includes
 *         `SOL-DEVNET`), 204 on success, 400 `{ code, message }` on refusal,
 *         `X-Request-Id` on both, and the mainnet-upgrade sentence.
 *         VERIFIED 2026-11-27.
 * @source https://developers.circle.com/openapi/configurations_1.yaml — the
 *         machine-readable spec the page renders. `TestnetBlockchain` enum,
 *         `FaucetRequest` schema, `bearerFormat: PREFIX:ID:SECRET`.
 *         VERIFIED 2026-11-27.
 * @confidence VERIFIED as documented; not exercised against the live endpoint,
 *             because that needs an upgraded Circle account. The amounts and the
 *             request limit below come from a page Circle has since **deleted**
 *             and are weaker — read their own notes.
 */
export const CIRCLE_FAUCET = {
  /** The one endpoint. POST, JSON body, bearer auth. */
  URL: "https://api.circle.com/v1/faucet/drips",

  /** `blockchain` value for Solana devnet. One of eleven documented testnets. */
  BLOCKCHAIN_SOLANA_DEVNET: "SOL-DEVNET",

  /** Documented success status. No body — do not try to parse one. */
  SUCCESS_STATUS: 204,

  /**
   * USDC per drip, in base units (20 USDC).
   *
   * Used for *reporting* only. A 204 carries no body, so the bot cannot know
   * what actually arrived; the treasury balance on the next pass is the truth.
   *
   * @source Circle's "Developer Console Faucet" page, which documented the API
   *         faucet's amounts in a table: USDC 20, SOL 0.01. Circle **deleted**
   *         that page around April 2026 and publishes no amounts anywhere now.
   *         Last live snapshot 2026-03-11:
   *         http://web.archive.org/web/20260311002456/https://developers.circle.com/w3s/developer-console-faucet
   * @confidence VERIFIED as published 2026-03; **UNVERIFIED as current**.
   */
  USDC_PER_DRIP: 20_000_000n,

  /**
   * Native SOL per drip, in lamports (0.01 SOL).
   *
   * Ten times less than `FAUCET.SOL_LAMPORTS` dispenses per claim, which is
   * worth knowing: the API is a usable SOL source but not a generous one.
   *
   * It is also the **only** programmatic SOL source available. The web faucet
   * does not dispense native SOL at all — its Solana entry lists USDC and EURC
   * only — and `requestAirdrop` answers 410 on the public devnet RPC.
   *
   * @source same deleted "Developer Console Faucet" table as `USDC_PER_DRIP`.
   * @confidence VERIFIED as published 2026-03; **UNVERIFIED as current**.
   */
  SOL_PER_DRIP_LAMPORTS: 10_000_000n,

  /**
   * The only rate limit Circle ever published for this endpoint: **ten requests
   * per developer account or team every 24 hours.**
   *
   * Note the unit — per *account*, not per address and not per key. Rotating
   * keys inside one account buys nothing, and asking from several addresses you
   * control draws on the same budget.
   *
   * This is what `FAUCET_TOPUP.DEFAULT_INTERVAL_SECONDS` is derived from.
   *
   * @source the deleted "Developer Console Faucet" page, "Request limits:
   *         Ten requests per developer account or team every 24 hours."
   * @confidence VERIFIED as published 2026-03; **UNVERIFIED as current**. The
   *             live API reference states no limit at all and declares no 429
   *             response for this operation.
   */
  DAILY_REQUEST_LIMIT: 10,

  /**
   * The **web** faucet's cooldown per address per blockchain, in seconds
   * (2 hours). Not the API's — the API is limited per account per day.
   *
   * Kept because hand-seeding is still the fallback when no Circle account has
   * been upgraded, and the arithmetic in the README depends on it.
   *
   * @source https://faucet.circle.com — "Developers can request 20 USDC on
   *         testnet every 2 hours, per address, and per blockchain."
   *         VERIFIED 2026-11-27.
   * @confidence VERIFIED as stated, with a caveat: the page's own embedded
   *             config gives every chain a 3 600 000 ms (1 hour) limit, so the
   *             enforced window is somewhere in 1–2 h and the copy and the code
   *             disagree. Assume 2 h.
   */
  WEB_COOLDOWN_SECONDS: 7_200,
} as const;

/**
 * Top-up bot parameters. Implementation in
 * `apps/orchestrator/src/faucet-topup.ts`.
 *
 * ## Why these are conservative
 *
 * The **live** API reference documents no rate limit for `/v1/faucet/drips` and
 * declares no 429 response for it. The only number Circle ever published is on a
 * page they have since deleted: ten requests per developer account per 24 hours
 * (`CIRCLE_FAUCET.DAILY_REQUEST_LIMIT`). `Retry-After` appears nowhere in
 * Circle's documentation at all, so there is probably nothing to read.
 *
 * A limit that is undocumented, deleted, or merely rumoured is a reason to ask
 * for less than you think you can have, not more. So: a default interval derived
 * from the one published figure, a hard floor of one attempt per hour that
 * configuration cannot lower, exponential backoff on every refusal including
 * 400, `Retry-After` honoured if it ever does appear, and a stop after a handful
 * of consecutive failures rather than a loop that hammers a wall forever.
 *
 * @source https://developers.circle.com/api-reference/wallets/programmable-wallets/request-testnet-tokens
 *         — carries no rate-limit statement. Absence VERIFIED 2026-11-27.
 * @source https://developers.circle.com/api-reference/wallets/rate-limits —
 *         the Wallets API's generic "POST: 5 requests per second" and 429. The
 *         faucet is not named there and is not under `/v1/w3s/`, so whether it
 *         applies is UNVERIFIED. Per-second limits are irrelevant to a bot that
 *         requests hourly at most, in any case.
 * @confidence product decision, not a vendor constant
 */
export const FAUCET_TOPUP = {
  /**
   * Hard floor between two attempts, in seconds (1 hour).
   *
   * Not a default — a **floor**. `LETHE_FAUCET_TOPUP_INTERVAL_SECONDS` can only
   * raise it. A config typo must not turn this into a request loop against a
   * free shared endpoint.
   */
  MIN_INTERVAL_SECONDS: 3_600,

  /**
   * Default interval between attempts, in seconds (2.4 hours).
   *
   * `86 400 / CIRCLE_FAUCET.DAILY_REQUEST_LIMIT` — exactly the published budget
   * spread evenly, so a bot left running for a day uses its ten requests and not
   * an eleventh. Derived rather than picked, because a round number here would
   * either waste the allowance or exceed it.
   */
  DEFAULT_INTERVAL_SECONDS: 8_640,

  /**
   * Default treasury balance to top up towards, in base units (200 USDC).
   *
   * Twenty claims at the 10 USDC rate. Above this the bot skips: a faucet claim
   * you did not need is one someone else could have had.
   */
  TARGET_USDC: 200_000_000n,

  /**
   * Consecutive failures after which the bot stops and says why.
   *
   * Five, because the two likely causes — no mainnet upgrade on the account, or
   * a revoked key — are both permanent, and a bot that retries a permanent
   * failure forever is just a slow denial of service against a vendor.
   */
  MAX_CONSECUTIVE_FAILURES: 5,

  /** Backoff multiplier per consecutive failure, applied to the interval. */
  BACKOFF_FACTOR: 2,

  /** Ceiling on the backoff, in seconds (24 hours). */
  MAX_BACKOFF_SECONDS: 86_400,

  /** Request timeout, in milliseconds. */
  REQUEST_TIMEOUT_MS: 15_000,
} as const;

/**
 * Rent-exempt minimum for an account with no data, in lamports
 * (0.00089088 SOL).
 *
 * The floor `pnpm faucet:reclaim` leaves behind when it sweeps a test wallet's
 * SOL: take the balance down to this and the account survives; take it to zero
 * and the runtime may purge it. Used for *estimates* and for the dry-run
 * report. Anything that must be exact asks the RPC via
 * `getMinimumBalanceForRentExemption(0)`.
 *
 * @source https://solana.com/docs/core/accounts#rent — the rent formula at the
 *         default rate for a 0-byte account (128 bytes of account overhead).
 * @confidence VERIFIED at the current rent rate; it moves if Solana ever
 *             changes `lamports_per_byte_year`.
 */
export const SYSTEM_ACCOUNT_RENT_LAMPORTS = 890_880n;
