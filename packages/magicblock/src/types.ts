/**
 * Request and response types for the MagicBlock Private Payments API.
 *
 * @source https://docs.magicblock.gg/pages/private-ephemeral-rollups-pers/api-reference/per/deposit
 * @source https://docs.magicblock.gg/pages/private-ephemeral-rollups-pers/api-reference/per/withdraw
 * @source https://docs.magicblock.gg/pages/ephemeral-spl-token/private-payments
 *
 * The API is "build, don't send": every mutating endpoint returns an UNSIGNED
 * base64 transaction plus the list of signers it needs. We sign locally and
 * submit. Keys never leave the machine.
 */

/**
 * Which rollup the operation executes on.
 *
 * TRAP: `mainnet` and `devnet` run on a PUBLIC ephemeral rollup. Only the
 * `-private` variants execute inside the Intel TDX Private Ephemeral Rollup.
 * Picking the wrong one is a silent privacy downgrade, not an error — nothing
 * fails, you just have no privacy.
 */
export type MagicBlockCluster = "mainnet" | "devnet" | "mainnet-private" | "devnet-private";

/** Where a balance lives: on Solana (`base`) or inside the rollup (`ephemeral`). */
export type BalanceLocation = "base" | "ephemeral";

/** Every build endpoint returns this shape. */
export interface BuiltTransaction {
  kind: "deposit" | "withdraw" | "transfer";
  version: "legacy" | "v0";
  /** The unsigned transaction, base64-encoded. */
  transactionBase64: string;
  /** Where to submit it: the base layer or the rollup RPC. */
  sendTo: BalanceLocation;
  recentBlockhash?: string;
  lastValidBlockHeight?: number;
  instructionCount?: number;
  /** Addresses whose signatures are required before submission. */
  requiredSigners: string[];
  validator?: string;
}

/**
 * `POST /v1/spl/deposit` — LEG 1, SHIELD.
 *
 * NOTE WHAT IS ABSENT: `private` and `cluster`, for the reason spelled out on
 * `TransferRequest` below. A caller passing `private: false` here deposited
 * into a readable balance, leaving the HOP nothing to hide; a public `cluster`
 * downgraded the whole flow silently. `MagicBlockClient` pins both.
 */
export interface DepositRequest {
  /** Wallet performing the deposit. */
  owner: string;
  /** Base-unit amount. Minimum 1. */
  amount: number;
  /**
   * Token mint.
   *
   * ALWAYS pass this. The API defaults to the MAINNET USDC mint even when
   * `cluster` is a devnet one, which produces a confusing empty balance rather
   * than an error.
   */
  mint: string;
  validator?: string;
  /** Initialize the ephemeral ATA if absent. Defaults to true. */
  initIfMissing?: boolean;
  initVaultIfMissing?: boolean;
  initAtasIfMissing?: boolean;
  /** `true` uses the shuttle flow, `false` the legacy direct path. Defaults true. */
  idempotent?: boolean;
  /**
   * Pay fees via MagicBlock's sponsor instead of the owner's SOL.
   *
   * Costs a flat 0.2 USDC/USDT relay fee and requires an amount of at least
   * 0.5 tokens. This is how wallet B operates without ever holding SOL — see
   * docs/adr/0004-fresh-recipient-wallet-strategy.md.
   */
  gasless?: boolean;
}

/**
 * `POST /v1/spl/transfer` — LEG 2, HOP.
 *
 * NOTE WHAT IS ABSENT: `visibility` and `cluster`. Both used to be optional
 * fields here, which meant a caller could pass `visibility: "public"` or a
 * public `cluster` and get a fully visible transfer out of a method called
 * `buildPrivateTransfer`. `MagicBlockClient` now pins both itself and the
 * compiler refuses the override. They are the privacy switch
 * (docs/02-privacy-model.md §4), not a knob.
 */
export interface TransferRequest {
  from: string;
  to: string;
  mint: string;
  amount: number;
  /** Which balance to debit. For the HOP both sides are `ephemeral`. */
  fromBalance?: BalanceLocation;
  /** Which balance to credit. */
  toBalance?: BalanceLocation;
  initIfMissing?: boolean;
  initAtasIfMissing?: boolean;
  initVaultIfMissing?: boolean;
  gasless?: boolean;
  /**
   * Random delivery delay window for a private transfer, in milliseconds.
   * MagicBlock's validator delivers somewhere inside it, which blurs the timing
   * link between the sender's transaction and the recipient's credit.
   *
   * Decimal **strings**: the live API answers 422 "expected string, received
   * number" to a JSON number (measured 2026-11-28).
   */
  minDelayMs?: string;
  maxDelayMs?: string;
}

/**
 * `POST /v1/spl/withdraw` — LEG 3, UNSHIELD.
 *
 * NOTE WHAT IS ABSENT: `cluster`. An UNSHIELD aimed at the public `devnet`
 * instead of `devnet-private` reads an empty balance rather than erroring, so
 * `MagicBlockClient` pins it.
 */
export interface WithdrawRequest {
  owner: string;
  mint: string;
  amount: number;
  validator?: string;
  initIfMissing?: boolean;
  initAtasIfMissing?: boolean;
  escrowIndex?: number;
  idempotent?: boolean;
  gasless?: boolean;
  /** With `gasless`, deduct the relay fee from the ephemeral balance instead of base. */
  feeBalance?: BalanceLocation;
}

/** `GET /v1/spl/balance` */
export interface BalanceResponse {
  owner: string;
  mint: string;
  /** Base-unit amount as a string, to survive values beyond Number.MAX_SAFE_INTEGER. */
  amount: string;
  cluster?: string;
}

/** `GET /v1/spl/challenge` — step 1 of the bearer-token handshake. */
export interface ChallengeResponse {
  /** The message to sign with the wallet's key. */
  challenge: string;
  expiresAt?: string;
}

/** `POST /v1/spl/login` — step 2 of the handshake. */
export interface LoginResponse {
  token: string;
  expiresAt?: string;
}

/**
 * `GET /health` — the service-wide liveness probe.
 *
 * Deliberately NOT `/v1/spl/health`, which is a 404. See
 * `MAGICBLOCK_HEALTH_PATH` in `client.ts` for the probe output.
 */
export interface HealthResponse {
  status: string;
}
