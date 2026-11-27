/**
 * The treasury top-up bot — refilling `POST /v1/faucet` without a human.
 *
 * ## The problem it solves
 *
 * The faucet dispenses from a pre-funded treasury that Circle's **web** faucet
 * seeds 20 USDC at a time with a 2-hour cooldown. At 10 USDC per claim, a pot of
 * 50 claims is 25 web-faucet visits, which is two days of walking to the
 * computer every two hours. That is the problem. This module is the fix.
 *
 * ## One sanctioned path, and no other
 *
 * Circle publishes an **authenticated** faucet endpoint:
 *
 * ```http
 * POST https://api.circle.com/v1/faucet/drips
 * Authorization: Bearer <PREFIX:ID:SECRET>
 * { "address": "<base58>", "blockchain": "SOL-DEVNET", "usdc": true, "native": true }
 * ```
 *
 * That is the only thing this module talks to. `faucet.circle.com` is
 * captcha-gated, and **that captcha is an anti-abuse control on a shared free
 * resource**: there is no browser here, no captcha-solving service, and no
 * HTML-scraping fallback. When the API is unavailable the bot *reports and
 * stops*. If a future change to this file starts to look like a workaround for
 * the captcha, the answer is still "report and stop".
 *
 * `native: true` is not decoration. `requestAirdrop` answers 410 on the public
 * devnet RPC (see `planSolLeg` in `faucet.ts`), and the **web** faucet dispenses
 * no native SOL at all — its Solana entry offers USDC and EURC only. So this
 * endpoint is the only programmatic source of devnet SOL we have, which is why
 * both flags are always set. It is a thin source: 0.01 SOL per drip, against the
 * 0.1 a claim hands out.
 *
 * ## Rate-limit discipline
 *
 * The live API reference documents **no** rate limit for this endpoint and
 * declares no 429 for it. The only figure Circle ever published — on a page they
 * have since deleted — is **ten requests per developer account every 24 hours**,
 * and note the unit: per *account*, so rotating keys buys nothing. `Retry-After`
 * appears nowhere in Circle's documentation at all.
 *
 * A limit that is undocumented, deleted, or rumoured is a reason to ask for less
 * than you think you can have, so:
 *
 *   - a default interval of `86 400 / 10` seconds, which is that budget spread
 *     evenly (`FAUCET_TOPUP.DEFAULT_INTERVAL_SECONDS`);
 *   - a **hard floor of one attempt per hour** that configuration can raise but
 *     never lower (`FAUCET_TOPUP.MIN_INTERVAL_SECONDS`);
 *   - `Retry-After` honoured when present, clamped up to the floor, on the
 *     assumption it will never actually be there;
 *   - exponential backoff on 429 **and on every other refusal**, including 400 —
 *     a 400 means Circle refused on the merits, and retrying that tightly is
 *     abuse rather than resilience;
 *   - a stop after `maxConsecutiveFailures`, because the likeliest cause by far
 *     is permanent: an account that has not been upgraded to mainnet answers
 *     **403** to every key, and a bot that retries a permanent failure forever is
 *     a slow denial of service.
 *
 * ## What it never does
 *
 * - **Never logs the API key**, not even truncated. There is a test for that.
 * - **Never claims when it does not need to.** The treasury balance is read
 *   first and a balance at or above the target skips the drip entirely. A faucet
 *   claim you did not need is one someone else could have had.
 * - **Never holds key material.** It needs the treasury *pubkey* and nothing
 *   else — it reads a balance and asks Circle to send money to an address. No
 *   signing, so no keypair.
 * - **Never runs off devnet.** Hard guard, same as the handler.
 *
 * ## Durable state
 *
 * Last attempt, last success, consecutive failures, total claimed. On disk,
 * written atomically, read back on boot — so the cooldown survives a restart.
 * That is the whole point: a process that forgets its cooldown on restart is a
 * process that hammers Circle every time you edit a file.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Connection, PublicKey } from "@solana/web3.js";
import {
  CIRCLE_FAUCET,
  FAUCET_TOPUP,
  USDC_MINT,
  baseUnitsToUsdc,
  loadFaucetConfig,
  type FaucetTopupConfig,
  type Network,
} from "@lethe/config";
import { expandPath } from "@lethe/core";
import { associatedTokenAddress, formatSol, loadFaucetTreasury } from "./faucet.js";
import { logger } from "./log.js";

// ---------------------------------------------------------------------------
// Circle's drip endpoint
// ---------------------------------------------------------------------------

/**
 * What one call to `/v1/faucet/drips` produced.
 *
 * Four outcomes, not two, because the right *next move* differs for each: a 204
 * resets the failure count, a 400 is a considered refusal to back off from, a
 * 429 carries its own instruction in `Retry-After`, and an unreachable endpoint
 * is nobody's fault and still must not turn into a tight loop.
 */
export type CircleDripOutcome =
  /** 204 No Content. The drip is on its way; there is no body to read. */
  | { kind: "dripped"; requestId: string | null }
  /** Circle refused on the merits. `code` and `message` are theirs, verbatim. */
  | {
      kind: "refused";
      status: number;
      code: number | null;
      message: string;
      requestId: string | null;
    }
  /** 429. `retryAfterSeconds` is `null` when the header was absent. */
  | { kind: "rate-limited"; retryAfterSeconds: number | null; requestId: string | null }
  /** Never reached Circle: DNS, TLS, timeout, offline. */
  | { kind: "unreachable"; detail: string };

export interface CircleDripRequest {
  /** Treasury pubkey, base58. Public information. */
  address: string;
  /**
   * Circle API key, `PREFIX:ID:SECRET`.
   *
   * Goes into one `Authorization` header and nowhere else. Never interpolated
   * into a message, a thrown error, or a log line.
   */
  apiKey: string;
  /** Defaults to `CIRCLE_FAUCET.BLOCKCHAIN_SOLANA_DEVNET`. Devnet only. */
  blockchain?: string;
  /**
   * The `X-Request-Id` to send. Defaults to a fresh UUIDv4.
   *
   * Circle accepts this as a **request** header and echoes it back as a response
   * header, and its own docs are explicit that it "must be a UUID to appear in
   * logs" — a non-UUID is accepted and then silently dropped by their tracing.
   * Sending one means a failed drip is traceable in Circle's console rather than
   * only in ours, which is the difference between a support ticket they can
   * answer and one they cannot.
   *
   * It is **not** an idempotency key. `/v1/faucet/drips` has no idempotency
   * support at all, which is a further reason the bot persists its attempt
   * before making it.
   */
  requestId?: string;
  /** Defaults to `fetch`. Injected in tests, which is why this module is offline. */
  fetchImpl?: typeof fetch;
  /** Defaults to `FAUCET_TOPUP.REQUEST_TIMEOUT_MS`. */
  timeoutMs?: number;
}

/**
 * Ask Circle for a drip. **Never throws** — every failure is an outcome.
 *
 * Both halves are requested (`usdc: true`, `native: true`) because the treasury
 * needs both and asking twice would spend two of a documented ten daily
 * requests on one top-up.
 *
 * `X-Request-Id` is sent *and* read back. Sent, so the call is traceable on
 * Circle's side; read, because it is the only observable a 204 carries at all
 * and the first thing Circle support asks for.
 */
export async function requestCircleDrip(request: CircleDripRequest): Promise<CircleDripOutcome> {
  const fetchImpl = request.fetchImpl ?? fetch;
  const timeoutMs = request.timeoutMs ?? FAUCET_TOPUP.REQUEST_TIMEOUT_MS;
  const sentRequestId = request.requestId ?? randomUUID();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(CIRCLE_FAUCET.URL, {
      method: "POST",
      headers: {
        // The one place the key appears.
        authorization: `Bearer ${request.apiKey}`,
        "content-type": "application/json",
        "x-request-id": sentRequestId,
      },
      body: JSON.stringify({
        address: request.address,
        blockchain: request.blockchain ?? CIRCLE_FAUCET.BLOCKCHAIN_SOLANA_DEVNET,
        usdc: true,
        native: true,
      }),
      signal: controller.signal,
    });

    // Circle echoes ours back, but fall back to the one we sent so the id in the
    // log is always the id Circle can look up.
    const requestId = header(response, "x-request-id") ?? sentRequestId;

    if (response.status === CIRCLE_FAUCET.SUCCESS_STATUS) {
      return { kind: "dripped", requestId };
    }

    if (response.status === 429) {
      return { kind: "rate-limited", retryAfterSeconds: retryAfter(response), requestId };
    }

    const { code, message } = await readRefusal(response);
    return {
      kind: "refused",
      status: response.status,
      code,
      message: annotate(response.status, message),
      requestId,
    };
  } catch (cause) {
    // An abort is a timeout here; there is no other abort path.
    const aborted = cause instanceof Error && cause.name === "AbortError";
    return {
      kind: "unreachable",
      detail: aborted ? `timed out after ${timeoutMs}ms` : describe(cause),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Parse Circle's `{ code, message }` error body, tolerating anything else.
 *
 * A refusal must never become an exception: a vendor serving an HTML error page
 * through a proxy is exactly the moment the bot needs to back off cleanly rather
 * than crash the orchestrator it lives inside.
 */
async function readRefusal(
  response: Pick<Response, "status" | "statusText" | "text">,
): Promise<{ code: number | null; message: string }> {
  let raw = "";
  try {
    raw = await response.text();
  } catch {
    raw = "";
  }

  try {
    const parsed = JSON.parse(raw) as { code?: unknown; message?: unknown };
    const code = typeof parsed.code === "number" ? parsed.code : null;
    const message = typeof parsed.message === "string" ? parsed.message : "";
    if (message) return { code, message };
  } catch {
    // Not JSON. Fall through to the raw text.
  }

  const trimmed = raw.trim().slice(0, 200);
  return {
    code: null,
    message: trimmed || `${response.status} ${response.statusText || "(no body)"}`,
  };
}

/**
 * Add the interpretation Circle's own message does not give you.
 *
 * A 403 here is not a generic permissions error. It is, in practice, *the*
 * symptom of the mainnet-upgrade gate: a developer account that has not been
 * upgraded gets 403 from this endpoint with any key — restricted, standard, or
 * absent — even though the API reference only documents 400. Saying so turns a
 * dead end into a next step, and it is the single most likely failure an
 * operator of this bot will meet.
 */
function annotate(status: number, message: string): string {
  if (status !== 403) return message;
  return (
    `${message} — a 403 from /v1/faucet/drips almost always means the Circle developer ` +
    "account has not been upgraded to mainnet. That is the documented prerequisite for this " +
    "endpoint, and no key will work until it is done (console.circle.com → UPGRADE TO PROD; " +
    "individual accounts are allowed, a payment method is required)."
  );
}

function header(response: Pick<Response, "headers">, name: string): string | null {
  try {
    return response.headers.get(name);
  } catch {
    return null;
  }
}

/** `Retry-After` as whole seconds. Accepts the delta-seconds form only. */
function retryAfter(response: Pick<Response, "headers">): number | null {
  const raw = header(response, "retry-after");
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  // The HTTP-date form is legal and Circle does not document using it. Treating
  // it as "absent" falls back to our own backoff, which is never shorter.
  return null;
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

// ---------------------------------------------------------------------------
// Durable state
// ---------------------------------------------------------------------------

/**
 * Everything the bot must remember across a restart.
 *
 * `nextEligibleAt` rather than "last attempt plus the interval", because the
 * wait is not always one interval: `Retry-After` and the backoff both move it,
 * and recomputing that from a timestamp after a restart would lose whatever
 * Circle told us.
 */
export interface FaucetTopupState {
  version: 1;
  /** Epoch ms of the last attempt that was actually sent. */
  lastAttemptAt: number | null;
  /** Epoch ms of the last 204. */
  lastSuccessAt: number | null;
  /** Epoch ms before which the bot must not try again. */
  nextEligibleAt: number | null;
  /** Failures since the last success. At `maxConsecutiveFailures` the bot stops. */
  consecutiveFailures: number;
  /** Successful drips served to this treasury. */
  drips: number;
  /**
   * USDC claimed, in base units, as a string.
   *
   * **Expected, not measured.** A 204 carries no body, so this is
   * `drips × CIRCLE_FAUCET.USDC_PER_DRIP`. The treasury's real balance is what
   * `pnpm faucet:status` reads off the chain next to it.
   */
  totalClaimedUsdc: string;
  /** Why the bot stopped, or `null` while it is still trying. */
  stoppedReason: string | null;
  /** The last `X-Request-Id`. Not a secret — it is what Circle support wants. */
  lastRequestId: string | null;
  /** The last refusal in Circle's own words. Never contains the key. */
  lastError: string | null;
}

export function emptyTopupState(): FaucetTopupState {
  return {
    version: 1,
    lastAttemptAt: null,
    lastSuccessAt: null,
    nextEligibleAt: null,
    consecutiveFailures: 0,
    drips: 0,
    totalClaimedUsdc: "0",
    stoppedReason: null,
    lastRequestId: null,
    lastError: null,
  };
}

/** Two methods. The cooldown needs exactly one record, and it is this one. */
export interface FaucetTopupStore {
  read(): Promise<FaucetTopupState>;
  write(state: FaucetTopupState): Promise<void>;
}

/**
 * State backed by a JSON file with atomic writes.
 *
 * Deliberately the same shape as `JsonFaucetStore` and `FlowStore`: write a
 * temporary file, `rename` it over the target. `rename` is atomic on POSIX and
 * replaces the destination on Windows, so a crash mid-write leaves the previous
 * file intact rather than a truncated one — and a truncated cooldown file is a
 * bot that forgets it is meant to be waiting.
 */
export class JsonFaucetTopupStore implements FaucetTopupStore {
  private cache: FaucetTopupState | null = null;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly path: string) {}

  async read(): Promise<FaucetTopupState> {
    if (this.cache) return { ...this.cache };

    const resolved = expandPath(this.path);
    try {
      const parsed = JSON.parse(readFileSync(resolved, "utf-8")) as Partial<FaucetTopupState>;
      this.cache = { ...emptyTopupState(), ...parsed, version: 1 };
    } catch {
      // No file yet, or an unreadable one. Starting from empty is right for the
      // first case. For the second it means one extra attempt, which the hard
      // interval floor already makes harmless.
      this.cache = emptyTopupState();
    }
    return { ...this.cache };
  }

  async write(state: FaucetTopupState): Promise<void> {
    this.queue = this.queue.then(() => {
      const resolved = expandPath(this.path);
      mkdirSync(dirname(resolved), { recursive: true });
      const temporary = `${resolved}.${process.pid}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      renameSync(temporary, resolved);
      this.cache = { ...state };
    });
    return this.queue;
  }
}

/** In-memory state. For tests. */
export class MemoryFaucetTopupStore implements FaucetTopupStore {
  private state: FaucetTopupState = emptyTopupState();

  async read(): Promise<FaucetTopupState> {
    return { ...this.state };
  }

  async write(state: FaucetTopupState): Promise<void> {
    this.state = { ...state };
  }
}

// ---------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------

export type TopupGate =
  /** Nothing is stopping an attempt. Read the balance next. */
  | { action: "ready" }
  /** Too soon. `untilMs` is epoch ms, `waitSeconds` is for the log. */
  | { action: "wait"; untilMs: number; waitSeconds: number }
  /** Done trying. `reason` says why, in words an operator can act on. */
  | { action: "stopped"; reason: string };

/**
 * Decide whether an attempt may be made *before* spending an RPC call or an
 * HTTP request on it. Pure, so every branch is a one-line test.
 *
 * Order matters: a stopped bot must not even read a balance, and a cooling-down
 * bot must not either. The cheap gates come first precisely because the point of
 * this function is to not do the expensive thing.
 */
export function gateTopup(args: {
  state: FaucetTopupState;
  now: number;
  maxConsecutiveFailures: number;
}): TopupGate {
  const { state, now } = args;

  if (state.stoppedReason) {
    return { action: "stopped", reason: state.stoppedReason };
  }
  if (state.consecutiveFailures >= args.maxConsecutiveFailures) {
    return { action: "stopped", reason: stopMessage(state, args.maxConsecutiveFailures) };
  }
  if (state.nextEligibleAt != null && now < state.nextEligibleAt) {
    const waitSeconds = Math.ceil((state.nextEligibleAt - now) / 1000);
    return { action: "wait", untilMs: state.nextEligibleAt, waitSeconds };
  }
  return { action: "ready" };
}

function stopMessage(state: FaucetTopupState, limit: number): string {
  return (
    `${limit} consecutive failures. Last one: ${state.lastError ?? "unknown"}` +
    `${state.lastRequestId ? ` (X-Request-Id ${state.lastRequestId})` : ""}. ` +
    "The two usual causes are both permanent: the Circle account has not been upgraded to " +
    "mainnet (/v1/faucet/drips requires it), or the key is wrong or revoked. Fix one of " +
    "those and delete the top-up state file to resume. Seeding by hand at " +
    "https://faucet.circle.com still works in the meantime."
  );
}

/**
 * How long to wait after a failure, in seconds.
 *
 * `interval × factor^failures`, capped, and never below the hard floor. A
 * `Retry-After` from Circle wins when it asks for *longer* — asking for shorter
 * than our own floor is not a licence to go faster.
 */
export function backoffSeconds(args: {
  intervalSeconds: number;
  consecutiveFailures: number;
  retryAfterSeconds?: number | null;
}): number {
  const exponent = Math.max(0, args.consecutiveFailures - 1);
  const grown = args.intervalSeconds * Math.pow(FAUCET_TOPUP.BACKOFF_FACTOR, exponent);
  const capped = Math.min(grown, FAUCET_TOPUP.MAX_BACKOFF_SECONDS);
  const requested = args.retryAfterSeconds ?? 0;
  return Math.max(capped, requested, FAUCET_TOPUP.MIN_INTERVAL_SECONDS);
}

// ---------------------------------------------------------------------------
// The bot
// ---------------------------------------------------------------------------

/** The one RPC method the bot needs. It reads a balance; it signs nothing. */
export interface TopupRpc {
  getTokenAccountBalance(address: PublicKey): Promise<{ value: { amount: string } }>;
}

export type TopupRunOutcome =
  /** Not on devnet, or no key. The loop never started. */
  | { action: "disabled"; reason: string }
  | { action: "stopped"; reason: string }
  | { action: "wait"; untilMs: number; waitSeconds: number }
  /** The treasury is already at or above the target. Nothing was requested. */
  | { action: "skip"; treasuryUsdc: bigint; targetUsdc: bigint }
  /** Circle answered 204. */
  | { action: "dripped"; requestId: string | null; treasuryUsdc: bigint }
  /** Circle refused, or was unreachable. `untilMs` is the next attempt. */
  | { action: "failed"; reason: string; untilMs: number; requestId: string | null };

export interface FaucetTopupDeps {
  /** Anything but `devnet` disables the bot outright. */
  network: Network;
  /** Treasury pubkey. The bot never sees the keypair, because it never signs. */
  treasury: PublicKey;
  rpc: TopupRpc;
  store: FaucetTopupStore;
  config: FaucetTopupConfig;
  /** Defaults to `fetch`. */
  fetchImpl?: typeof fetch;
  /** Injected for tests. Defaults to `Date.now`. */
  now?: () => number;
  /** Injected for tests. Defaults to `console.log`. */
  log?: (message: string) => void;
}

export interface FaucetTopupBot {
  /** One pass. Safe to call directly; the loop is just this on a timer. */
  runOnce(): Promise<TopupRunOutcome>;
  /** Start the loop. Idempotent. */
  start(): void;
  /** Stop the loop. The durable state is untouched, so a restart resumes. */
  stop(): void;
  /** Current durable state, for `pnpm faucet:status`. */
  state(): Promise<FaucetTopupState>;
}

/**
 * Build the bot.
 *
 * Everything external is injected — `fetch`, the RPC, the store, the clock — so
 * the whole thing is unit-testable offline, which is the only way to test a
 * rate-limit policy without becoming the abuse it is meant to prevent.
 */
export function createFaucetTopupBot(deps: FaucetTopupDeps): FaucetTopupBot {
  const log = deps.log ?? ((message: string) => console.log(message));
  const now = deps.now ?? (() => Date.now());
  const { config } = deps;
  const intervalMs = config.intervalSeconds * 1000;

  // Devnet mint, named literally, same as the handler. There is no mainnet
  // counterpart to a testnet faucet.
  const treasuryAta = associatedTokenAddress(deps.treasury, new PublicKey(USDC_MINT.devnet));

  let timer: NodeJS.Timeout | null = null;
  let running = false;

  const disabled = disabledReason(deps);

  async function runOnce(): Promise<TopupRunOutcome> {
    if (disabled) return { action: "disabled", reason: disabled };

    const state = await deps.store.read();
    const gate = gateTopup({
      state,
      now: now(),
      maxConsecutiveFailures: config.maxConsecutiveFailures,
    });

    if (gate.action === "stopped") {
      if (!state.stoppedReason) {
        await deps.store.write({ ...state, stoppedReason: gate.reason });
        log(`[faucet-topup] stopping. ${gate.reason}`);
      }
      return { action: "stopped", reason: gate.reason };
    }
    if (gate.action === "wait") {
      return { action: "wait", untilMs: gate.untilMs, waitSeconds: gate.waitSeconds };
    }

    // Only claims when needed. This read is the whole reason the bot is not
    // simply a cron entry: Circle's testnet faucet is a shared free resource.
    const treasuryUsdc = await readTreasuryUsdc(deps.rpc, treasuryAta, log);
    if (treasuryUsdc >= config.targetUsdc) {
      return { action: "skip", treasuryUsdc, targetUsdc: config.targetUsdc };
    }

    // Persist before acting. A crash between here and the response must not let
    // a restart fire a second request a second later.
    const attemptedAt = now();
    await deps.store.write({
      ...state,
      lastAttemptAt: attemptedAt,
      nextEligibleAt: attemptedAt + intervalMs,
    });

    log(
      `[faucet-topup] treasury holds ${baseUnitsToUsdc(treasuryUsdc)} USDC, target is ` +
        `${baseUnitsToUsdc(config.targetUsdc)}. Requesting a drip from Circle.`,
    );

    const outcome = await requestCircleDrip({
      address: deps.treasury.toBase58(),
      // Read from config at call time and handed straight to the header.
      apiKey: config.apiKey ?? "",
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    });

    if (outcome.kind === "dripped") {
      const drips = state.drips + 1;
      await deps.store.write({
        ...state,
        lastAttemptAt: attemptedAt,
        lastSuccessAt: attemptedAt,
        nextEligibleAt: attemptedAt + intervalMs,
        consecutiveFailures: 0,
        drips,
        totalClaimedUsdc: (BigInt(state.totalClaimedUsdc) + CIRCLE_FAUCET.USDC_PER_DRIP).toString(),
        stoppedReason: null,
        lastRequestId: outcome.requestId,
        lastError: null,
      });
      log(
        `[faucet-topup] Circle accepted the drip (204). Expect ~${baseUnitsToUsdc(
          CIRCLE_FAUCET.USDC_PER_DRIP,
        )} USDC and ${formatSol(CIRCLE_FAUCET.SOL_PER_DRIP_LAMPORTS)} SOL. ` +
          `X-Request-Id ${outcome.requestId ?? "(absent)"}. ` +
          `Next attempt in ${config.intervalSeconds}s at the earliest.`,
      );
      return { action: "dripped", requestId: outcome.requestId, treasuryUsdc };
    }

    const failure = describeFailure(outcome);
    const consecutiveFailures = state.consecutiveFailures + 1;
    const waitSeconds = backoffSeconds({
      intervalSeconds: config.intervalSeconds,
      consecutiveFailures,
      retryAfterSeconds: outcome.kind === "rate-limited" ? outcome.retryAfterSeconds : null,
    });
    const untilMs = attemptedAt + waitSeconds * 1000;
    const requestId = outcome.kind === "unreachable" ? null : outcome.requestId;
    const exhausted = consecutiveFailures >= config.maxConsecutiveFailures;

    const next: FaucetTopupState = {
      ...state,
      lastAttemptAt: attemptedAt,
      nextEligibleAt: untilMs,
      consecutiveFailures,
      lastRequestId: requestId,
      lastError: failure,
      stoppedReason: null,
    };
    next.stoppedReason = exhausted ? stopMessage(next, config.maxConsecutiveFailures) : null;
    await deps.store.write(next);

    log(
      `[faucet-topup] Circle refused: ${failure}. ` +
        `X-Request-Id ${requestId ?? "(absent)"}. ` +
        `Failure ${consecutiveFailures} of ${config.maxConsecutiveFailures}; ` +
        `backing off ${waitSeconds}s.`,
    );
    if (next.stoppedReason) log(`[faucet-topup] stopping. ${next.stoppedReason}`);

    return { action: "failed", reason: failure, untilMs, requestId };
  }

  /**
   * Schedule the next pass.
   *
   * The delay comes from the durable `nextEligibleAt` rather than a fixed
   * interval, so a `Retry-After` of two hours actually means two hours. Floored
   * at the hard minimum so a clock skew or a stale file cannot produce a tight
   * loop, and `unref`ed so the loop never keeps the process alive on its own.
   */
  function schedule(delayMs: number): void {
    if (!running) return;
    timer = setTimeout(() => {
      void tick();
    }, delayMs);
    timer.unref?.();
  }

  async function tick(): Promise<void> {
    let outcome: TopupRunOutcome;
    try {
      outcome = await runOnce();
    } catch (cause) {
      // A bug in here must not take the orchestrator down with it.
      log(`[faucet-topup] pass failed unexpectedly — ${describe(cause)}`);
      schedule(FAUCET_TOPUP.MIN_INTERVAL_SECONDS * 1000);
      return;
    }

    if (outcome.action === "disabled" || outcome.action === "stopped") {
      running = false;
      timer = null;
      return;
    }

    const floorMs = FAUCET_TOPUP.MIN_INTERVAL_SECONDS * 1000;
    const untilMs =
      outcome.action === "wait" || outcome.action === "failed" ? outcome.untilMs : null;
    const delayMs =
      untilMs != null ? Math.max(untilMs - now(), floorMs) : Math.max(intervalMs, floorMs);
    schedule(delayMs);
  }

  return {
    runOnce,

    start(): void {
      if (running) return;
      if (disabled) {
        log(`[faucet-topup] not starting: ${disabled}`);
        return;
      }
      running = true;
      log(
        `[faucet-topup] on. Target ${baseUnitsToUsdc(config.targetUsdc)} USDC, one attempt ` +
          `per ${config.intervalSeconds}s at most, stopping after ` +
          `${config.maxConsecutiveFailures} consecutive failures.`,
      );
      // Immediate first pass. Safe because the cooldown is durable: on a restart
      // inside the window this returns `wait` instead of requesting anything.
      void tick();
    },

    stop(): void {
      running = false;
      if (timer) clearTimeout(timer);
      timer = null;
    },

    state(): Promise<FaucetTopupState> {
      return deps.store.read();
    },
  };
}

/** Why the bot is not running, or `null` when it is good to go. */
function disabledReason(deps: FaucetTopupDeps): string | null {
  if (deps.network !== "devnet") {
    return `network is "${deps.network}". The top-up bot is devnet-only — there is no mainnet testnet faucet.`;
  }
  if (!deps.config.enabled) {
    return "LETHE_FAUCET_TOPUP_ENABLED is not true.";
  }
  if (!deps.config.apiKey) {
    return (
      "CIRCLE_API_KEY is not set. Get one from Circle's developer console; note that " +
      "/v1/faucet/drips requires the account to be upgraded to mainnet first. Until then, " +
      "seed the treasury by hand at https://faucet.circle.com."
    );
  }
  return null;
}

function describeFailure(outcome: Exclude<CircleDripOutcome, { kind: "dripped" }>): string {
  switch (outcome.kind) {
    case "rate-limited":
      return outcome.retryAfterSeconds != null
        ? `429 rate limited, Retry-After ${outcome.retryAfterSeconds}s`
        : "429 rate limited, no Retry-After";
    case "refused":
      return `${outcome.status}${outcome.code != null ? ` code ${outcome.code}` : ""}: ${outcome.message}`;
    case "unreachable":
      return `could not reach Circle — ${outcome.detail}`;
  }
}

/**
 * Read the treasury USDC balance, treating "cannot read" as zero.
 *
 * Same reasoning as the handler's version, with one difference that matters: an
 * unreadable balance here reads as "empty", which would make the bot *request*.
 * The hard interval floor is what keeps that from being expensive, and the line
 * is logged so an RPC outage is distinguishable from a dry treasury.
 */
async function readTreasuryUsdc(
  rpc: TopupRpc,
  ata: PublicKey,
  log: (message: string) => void,
): Promise<bigint> {
  try {
    const { value } = await rpc.getTokenAccountBalance(ata);
    return BigInt(value.amount);
  } catch (cause) {
    log(`[faucet-topup] could not read the treasury USDC balance — ${describe(cause)}`);
    return 0n;
  }
}

// ---------------------------------------------------------------------------
// Production wiring
// ---------------------------------------------------------------------------

export interface DevnetTopupOptions {
  rpc: TopupRpc;
  /** Treasury pubkey. No keypair — the bot does not sign. */
  treasury: PublicKey;
  /** Defaults to `devnet`. Anything else disables the bot. */
  network?: Network;
  /** Defaults to `loadFaucetConfig(process.env).topup`. */
  env?: NodeJS.ProcessEnv;
  log?: (message: string) => void;
}

/**
 * Wire a bot from the environment. One call for the entry point:
 *
 * ```ts
 * const bot = createDevnetTopupBot({ rpc: connection, treasury: treasury.publicKey });
 * bot.start(); // a no-op, with a reason logged, unless enabled and keyed
 * ```
 */
export function createDevnetTopupBot(options: DevnetTopupOptions): FaucetTopupBot {
  const config = loadFaucetConfig(options.env).topup;
  return createFaucetTopupBot({
    network: options.network ?? "devnet",
    treasury: options.treasury,
    rpc: options.rpc,
    store: new JsonFaucetTopupStore(config.statePath),
    config,
    ...(options.log ? { log: options.log } : {}),
  });
}

/**
 * Start the loop from the orchestrator's boot sequence, or explain why not.
 *
 * Returns `null` when the bot is not going to run, so the caller has nothing to
 * stop and no error to handle — every "not running" case is a logged sentence
 * rather than a thrown exception, because none of them should keep the
 * orchestrator from serving the pipeline.
 *
 * The treasury keypair is loaded here for exactly one reason: to read its public
 * key. The bot itself never receives it.
 */
export function startDevnetTopupBot(options: {
  network: Network;
  solanaRpcUrl: string;
  env?: NodeJS.ProcessEnv;
  log?: (message: string) => void;
}): FaucetTopupBot | null {
  const log = options.log ?? ((message: string) => logger.info(message));
  const config = loadFaucetConfig(options.env);

  if (!config.topup.enabled) return null;
  if (options.network !== "devnet") {
    log(`[faucet-topup] not starting: network is "${options.network}". Devnet only.`);
    return null;
  }
  if (!config.topup.apiKey) {
    log(
      "[faucet-topup] enabled but CIRCLE_API_KEY is not set. Note that /v1/faucet/drips " +
        "requires the Circle account to be upgraded to mainnet before any key works; until " +
        "then, `pnpm faucet:reclaim` and https://faucet.circle.com are the ways to refill.",
    );
    return null;
  }

  let treasury: PublicKey;
  try {
    treasury = loadFaucetTreasury(config.treasuryKeypairPath).publicKey;
  } catch (cause) {
    log(`[faucet-topup] not starting: ${describe(cause)}`);
    return null;
  }

  const bot = createFaucetTopupBot({
    network: options.network,
    treasury,
    rpc: new Connection(options.solanaRpcUrl, "confirmed"),
    store: new JsonFaucetTopupStore(config.topup.statePath),
    config: config.topup,
    log,
  });
  bot.start();
  return bot;
}
