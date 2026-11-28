/**
 * Typed client for the MagicBlock Private Payments API.
 *
 * Covers LEGS 1–3: SHIELD (deposit), HOP (private transfer), UNSHIELD (withdraw).
 *
 * Design notes:
 *
 * - The API is "build, don't send". Every mutating endpoint returns an unsigned
 *   base64 transaction and the signers it needs. This client never signs and
 *   never holds a key — signing lives in `@lethe/core`.
 *
 * - `mint` is REQUIRED on every call, even though the API treats it as optional.
 *   The upstream default is the mainnet USDC mint regardless of cluster, which
 *   silently produces an empty balance on devnet instead of an error. Making it
 *   required here converts a confusing runtime symptom into a compile error.
 *
 * - `cluster` defaults to the PRIVATE variant. The public variants exist and are
 *   selectable, but a privacy product should not have "no privacy" as its
 *   default.
 *
 * @source https://docs.magicblock.gg/pages/private-ephemeral-rollups-pers/api-reference/per/introduction
 */

import { MAGICBLOCK_CLUSTER, MAGICBLOCK_PAYMENTS_URL, type Network } from "@lethe/config";
import type {
  BalanceLocation,
  BalanceResponse,
  BuiltTransaction,
  ChallengeResponse,
  DepositRequest,
  HealthResponse,
  LoginResponse,
  MagicBlockCluster,
  TransferRequest,
  WithdrawRequest,
} from "./types.js";

/**
 * Service-wide liveness path.
 *
 * NOT under `/v1/spl`. Established by probing both, 2026-11-27:
 * `/v1/spl/health` answers 404 `{"error":{"code":"NOT_FOUND"}}` while `/health`
 * answers 200 `{"status":"ok"}`. Exported so a test can pin it and so the
 * reference docs have one place to cite.
 */
export const MAGICBLOCK_HEALTH_PATH = "/health";

export class MagicBlockError extends Error {
  override readonly name = "MagicBlockError";
  constructor(
    message: string,
    readonly status?: number,
    readonly body?: string,
  ) {
    super(message);
  }
}

export interface MagicBlockClientOptions {
  network: Network;
  baseUrl?: string;
  /**
   * Use the public ephemeral rollup instead of the TEE-backed private one.
   *
   * Defaults to `false`. Set it only when you are deliberately measuring the
   * non-private path — it is a complete privacy downgrade.
   */
  usePublicCluster?: boolean;
  /** Bearer token for protected reads. Obtain via `challenge` + `login`. */
  bearerToken?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class MagicBlockClient {
  private readonly baseUrl: string;
  private readonly cluster: MagicBlockCluster;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private bearerToken: string | undefined;

  constructor(options: MagicBlockClientOptions) {
    this.baseUrl = (options.baseUrl ?? MAGICBLOCK_PAYMENTS_URL).replace(/\/$/, "");
    const clusters = MAGICBLOCK_CLUSTER[options.network];
    this.cluster = (
      options.usePublicCluster ? clusters.public : clusters.private
    ) as MagicBlockCluster;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.bearerToken = options.bearerToken;
  }

  /** The cluster every request is tagged with. Log this — it is the privacy switch. */
  get activeCluster(): MagicBlockCluster {
    return this.cluster;
  }

  /** True when operations will execute inside the Intel TDX private rollup. */
  get isPrivate(): boolean {
    return this.cluster.endsWith("-private");
  }

  // -------------------------------------------------------------------------
  // LEG 1 — SHIELD
  // -------------------------------------------------------------------------

  /**
   * Build the deposit transaction that moves USDC from a Solana wallet into the
   * private rollup.
   *
   * This leg is PUBLIC on chain: an observer sees that `owner` deposited
   * `amount`. That is expected and unavoidable — the privacy comes from the HOP
   * that follows. See docs/02-privacy-model.md.
   *
   * `private` and `cluster` are pinned LAST for the same reason as in
   * `buildPrivateTransfer`: spread is last-wins, so with `...request` at the end
   * a caller passing `private: false` deposited into a readable balance and the
   * HOP that follows had nothing left to hide. `DepositRequest` no longer
   * declares either field, so the compiler refuses the override too.
   *
   * Do not reorder these keys.
   */
  async buildDeposit(request: DepositRequest): Promise<BuiltTransaction> {
    return this.post<BuiltTransaction>("/v1/spl/deposit", {
      // Defaults a caller may legitimately override.
      initIfMissing: true,
      initVaultIfMissing: true,
      initAtasIfMissing: true,
      ...request,
      // The privacy switch. Pinned last, deliberately unoverridable.
      private: true,
      cluster: this.cluster,
    });
  }

  // -------------------------------------------------------------------------
  // LEG 2 — HOP
  // -------------------------------------------------------------------------

  /**
   * Build the confidential transfer from wallet A's private balance to wallet
   * B's private balance.
   *
   * This is the leg that does the actual work. It executes inside the enclave;
   * only a state commitment reaches Solana. Both balances are `ephemeral`, which
   * matters: an `ephemeral -> base` transfer would publish the recipient and
   * defeat the entire flow.
   *
   * ## Why `...request` is spread FIRST
   *
   * Object spread is last-wins. With `...request` at the end, a caller passing
   * `visibility: "public"` or a public `cluster` overrode our defaults and got a
   * fully visible transfer out of a method named `buildPrivateTransfer` — the
   * silent downgrade of docs/02-privacy-model.md §4, with no error and no
   * signal. So the overridable conveniences go first, the caller's request goes
   * in the middle, and the two privacy fields are pinned LAST where nothing can
   * reach them. `TransferRequest` no longer declares them either, so the
   * compiler rejects the attempt before the spread order ever matters. Both
   * belt and braces: the types are the first line of defence, this order is the
   * second.
   *
   * Do not reorder these keys.
   */
  async buildPrivateTransfer(request: TransferRequest): Promise<BuiltTransaction> {
    if (!this.isPrivate) {
      throw new MagicBlockError(
        `Refusing to build a "private" transfer on cluster "${this.cluster}". ` +
          "The public clusters do not execute in the TEE, so this transfer would be " +
          "fully visible. Construct the client without usePublicCluster.",
      );
    }
    return this.post<BuiltTransaction>("/v1/spl/transfer", {
      // Defaults a caller may legitimately override.
      fromBalance: "ephemeral",
      toBalance: "ephemeral",
      initIfMissing: true,
      initAtasIfMissing: true,
      initVaultIfMissing: true,
      ...request,
      // The privacy switch. Pinned last, deliberately unoverridable.
      visibility: "private",
      cluster: this.cluster,
    });
  }

  // -------------------------------------------------------------------------
  // LEG 3 — UNSHIELD
  // -------------------------------------------------------------------------

  /**
   * Build the withdrawal that moves wallet B's private balance out to its own
   * Solana token account.
   *
   * Public on chain — an observer sees B receive `amount`. Again expected: the
   * link they cannot make is the one back to A.
   *
   * `cluster` is pinned LAST. There is no `visibility` here — the withdrawal is
   * public by nature — but the cluster still decides whether this call lands on
   * `devnet-private` or the public `devnet`, and an UNSHIELD against the wrong
   * cluster reads an empty balance rather than failing loudly (see the
   * `DepositRequest.mint` note for the same trap on the mint).
   *
   * Do not reorder these keys.
   */
  async buildWithdraw(request: WithdrawRequest): Promise<BuiltTransaction> {
    return this.post<BuiltTransaction>("/v1/spl/withdraw", {
      // Defaults a caller may legitimately override.
      initIfMissing: true,
      initAtasIfMissing: true,
      ...request,
      // Pinned last, deliberately unoverridable.
      cluster: this.cluster,
    });
  }

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  /**
   * Public base-layer balance. No auth required.
   *
   * The query field is `address`, not `owner` — verified live on 2026-11-28:
   * `GET /v1/spl/balance?owner=…` answers 422 "address is required".
   */
  async getBalance(address: string, mint: string): Promise<BalanceResponse> {
    return this.get<BalanceResponse>("/v1/spl/balance", { address, mint, cluster: this.cluster });
  }

  /**
   * Private rollup balance. Requires a bearer token.
   *
   * A 401 here means the challenge/login handshake was skipped, not that the
   * balance is zero. Call `authenticate` first.
   */
  async getPrivateBalance(address: string, mint: string): Promise<BalanceResponse> {
    if (!this.bearerToken) {
      throw new MagicBlockError(
        "getPrivateBalance requires a bearer token. Run the challenge -> sign -> login " +
          "handshake first (see authenticate()), or pass bearerToken to the constructor.",
      );
    }
    // `address`, not `owner`: the API's validator names it (verified 2026-11-28).
    return this.get<BalanceResponse>("/v1/spl/private-balance", {
      address,
      mint,
      cluster: this.cluster,
    });
  }

  // -------------------------------------------------------------------------
  // Auth handshake
  // -------------------------------------------------------------------------

  /** Step 1: fetch a challenge string for the wallet to sign. */
  async getChallenge(pubkey: string): Promise<ChallengeResponse> {
    return this.get<ChallengeResponse>("/v1/spl/challenge", { pubkey, cluster: this.cluster });
  }

  /**
   * Step 2: exchange a signed challenge for a bearer token.
   *
   * The body must echo the `challenge` itself alongside the signature. Without
   * it the API answers 422 "Missing required fields: pubkey, challenge,
   * signature" — the 422 recorded under OQ-1 (verified 2026-11-28).
   */
  async login(pubkey: string, challenge: string, signatureBase58: string): Promise<LoginResponse> {
    const result = await this.post<LoginResponse>("/v1/spl/login", {
      pubkey,
      challenge,
      signature: signatureBase58,
      cluster: this.cluster,
    });
    this.bearerToken = result.token;
    return result;
  }

  /**
   * Full handshake. `sign` receives the challenge bytes and returns a base58
   * signature — the client never sees a private key.
   */
  async authenticate(
    pubkey: string,
    sign: (challenge: string) => Promise<string> | string,
  ): Promise<string> {
    const { challenge } = await this.getChallenge(pubkey);
    const signature = await sign(challenge);
    const { token } = await this.login(pubkey, challenge, signature);
    return token;
  }

  /**
   * Submit a signed transaction through MagicBlock's router.
   *
   * `sendTo` is the `sendTo` of the `BuiltTransaction` that was signed: it is
   * what tells the router whether the transaction belongs on the base layer or
   * in the rollup. The body fields are `transactionBase64` and `sendTo` —
   * verified live on 2026-11-28, when `{ transaction, cluster }` answered 422
   * "transactionBase64 is required … sendTo: expected one of base|ephemeral".
   */
  async sendTransaction(
    transactionBase64: string,
    sendTo: BalanceLocation,
  ): Promise<{ signature: string }> {
    return this.post<{ signature: string }>("/v1/transaction/send", {
      transactionBase64,
      sendTo,
      cluster: this.cluster,
    });
  }

  /**
   * Liveness probe. Used by `pnpm cli doctor`.
   *
   * The path is `/health`, NOT `/v1/spl/health` — the probe is service-wide and
   * sits outside the versioned SPL namespace. Verified live on 2026-11-27:
   *
   * ```
   * GET https://payments.magicblock.app/v1/spl/health
   *   -> 404 {"error":{"code":"NOT_FOUND","message":"Route not found"}}
   * GET https://payments.magicblock.app/health
   *   -> 200 {"status":"ok"}
   * ```
   *
   * This matters beyond a cosmetic red tick: `cli doctor`'s MagicBlock check is
   * the only automated guard we have against the `devnet` vs `devnet-private`
   * silent privacy downgrade (docs/02-privacy-model.md §4). A probe that can
   * never be green makes the whole check decorative.
   */
  async health(): Promise<HealthResponse> {
    return this.get<HealthResponse>(MAGICBLOCK_HEALTH_PATH, {});
  }

  // -------------------------------------------------------------------------
  // Transport
  // -------------------------------------------------------------------------

  private async get<T>(path: string, query: Record<string, string>): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [key, value] of Object.entries(query)) {
      if (value != null) url.searchParams.set(key, value);
    }
    return this.request<T>(url.toString(), { method: "GET" });
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>(`${this.baseUrl}${path}`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });
  }

  private async request<T>(url: string, init: RequestInit): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    const headers: Record<string, string> = {
      accept: "application/json",
      ...((init.headers as Record<string, string>) ?? {}),
    };
    if (this.bearerToken) headers.authorization = `Bearer ${this.bearerToken}`;

    try {
      const response = await this.fetchImpl(url, { ...init, headers, signal: controller.signal });
      const text = await response.text();

      if (!response.ok) {
        throw new MagicBlockError(
          `MagicBlock ${init.method} ${url} failed: ${response.status} ${response.statusText}`,
          response.status,
          text,
        );
      }

      try {
        return JSON.parse(text) as T;
      } catch {
        throw new MagicBlockError(
          `MagicBlock ${init.method} ${url} returned non-JSON: ${text.slice(0, 200)}`,
          response.status,
          text,
        );
      }
    } catch (error) {
      if (error instanceof MagicBlockError) throw error;
      if (error instanceof Error && error.name === "AbortError") {
        throw new MagicBlockError(
          `MagicBlock request timed out after ${this.timeoutMs}ms (${url})`,
        );
      }
      throw new MagicBlockError(
        `MagicBlock request errored: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Convenience factory mirroring the shape of `loadConfig`. */
export function createMagicBlockClient(options: MagicBlockClientOptions): MagicBlockClient {
  return new MagicBlockClient(options);
}
