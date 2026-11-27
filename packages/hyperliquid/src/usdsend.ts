/**
 * FORWARD — step 7. The HyperCore-internal transfer that ends the pipeline.
 *
 * Steps 5 and 6 leave the user's USDC sitting in the relay's HyperCore account.
 * That is the worst possible place for it, and this module is what gets it out:
 * a `usdSend` exchange action, signed by the relay's EVM key, that moves the
 * balance to the account the user actually trades from.
 *
 * Why the forward exists at all: if the bridge named the user's own account, an
 * observer would learn that account X was funded through the pool and for how
 * much. The destination travels in the intent and in this action — never in a
 * Solana transaction. See ADR-0008.
 *
 * ## The signature
 *
 * `usdSend` is a *user-signed* action, not an L1 action: the payload is EIP-712
 * typed data over secp256k1, POSTed to `/exchange`. We build the digest by hand
 * rather than pull in `ethers` or `viem` — this package is a lean client that
 * must stay importable from a browser bundle, and the whole encoding is four
 * keccak calls:
 *
 *     typeHash        = keccak256("HyperliquidTransaction:UsdSend(string …)")
 *     structHash      = keccak256(typeHash ‖ keccak(chain) ‖ keccak(dest) ‖ keccak(amount) ‖ uint256(time))
 *     domainSeparator = keccak256(keccak256(EIP712Domain(…)) ‖ keccak(name) ‖ keccak(version) ‖ uint256(chainId) ‖ address)
 *     digest          = keccak256(0x19 0x01 ‖ domainSeparator ‖ structHash)
 *
 * Hand-rolled EIP-712 fails *opaquely* — a wrong digest produces a perfectly
 * valid signature by some *other* key, and the server answers with nothing more
 * useful than "user must deposit first". So the encoding is pinned in
 * `usdsend.test.ts` against the published known-answer vector from
 * Hyperliquid's own Python SDK, which this implementation reproduces exactly
 * (r, s and v). Do not change a byte of the encoding without re-running it.
 *
 * It is also **server-confirmed**. Signing a `usdSend` with a random unfunded
 * key and posting it to testnet returns
 *
 *     {"status":"err","response":"Must deposit before performing actions.
 *                                 User: 0xc32ced09f5a5eadffa849637dd592c5235f80a67"}
 *
 * where that address is the one we derived from the key ourselves. Hyperliquid
 * recovered our signer from our digest, so the domain, the type hash, the
 * struct hash, the `0x1901` prefix, the 27/28 convention and the zero-padded
 * `r`/`s` are all agreed on by the other side. Costs nothing to repeat: an
 * unfunded key can only ever be refused.
 *
 * ## `signatureChainId` is not the network
 *
 * The one genuine trap. `signatureChainId` is the chain the *wallet* thinks it
 * is signing for; Hyperliquid's own comment is "can be any chain". What keeps a
 * testnet signature from replaying on mainnet is `hyperliquidChain`, the string
 * inside the signed struct. The real invariant is therefore narrow and easy to
 * break by hand:
 *
 *     domain.chainId === Number(action.signatureChainId)
 *
 * so this module derives the domain from `signatureChainId` instead of letting
 * a caller pass both and desync them.
 *
 * @source https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint
 * @source https://github.com/hyperliquid-dex/hyperliquid-python-sdk/blob/master/hyperliquid/utils/signing.py
 */

import { HYPERLIQUID_API_URL, baseUnitsToUsdc, type Network } from "@lethe/config";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";

import {
  HyperliquidError,
  PreflightFailedError,
  preTransferCheck,
  type PreTransferCheck,
} from "./info.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** EIP-712 `primaryType` for the action. The `:` is part of the name. */
export const USD_SEND_PRIMARY_TYPE = "HyperliquidTransaction:UsdSend";

/**
 * `encodeType` of the signed struct. Field order is load-bearing — it is the
 * preimage of the type hash, so reordering silently changes the signature.
 *
 * @source https://github.com/hyperliquid-dex/hyperliquid-python-sdk/blob/master/hyperliquid/utils/signing.py (USD_SEND_SIGN_TYPES)
 */
export const USD_SEND_TYPE_STRING =
  `${USD_SEND_PRIMARY_TYPE}(` +
  "string hyperliquidChain," +
  "string destination," +
  "string amount," +
  "uint64 time" +
  ")";

/** `encodeType` of the EIP-712 domain, in the 4-field form Hyperliquid uses. */
export const EIP712_DOMAIN_TYPE_STRING =
  "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)";

/** Domain `name`. Shared by every user-signed Hyperliquid action. */
export const EIP712_DOMAIN_NAME = "HyperliquidSignTransaction";

/** Domain `version`. */
export const EIP712_DOMAIN_VERSION = "1";

/**
 * Domain `verifyingContract`. Zero because nothing here is a contract call —
 * the action is executed by HyperCore, not by an EVM contract.
 */
export const EIP712_VERIFYING_CONTRACT = "0x0000000000000000000000000000000000000000";

/**
 * `signatureChainId` we sign with: Arbitrum Sepolia, `0x66eee` = 421614.
 *
 * Not a network selector. Hyperliquid's Python SDK hardcodes this value for
 * **both** mainnet and testnet, with the comment "signatureChainId is the chain
 * used by the wallet to sign and can be any chain. hyperliquidChain determines
 * the environment and prevents replaying an action on a different chain." The
 * web frontend sends `0xa4b1` (Arbitrum One, 42161) instead; both are accepted
 * because the only constraint is that it match the signing domain.
 *
 * @source https://github.com/hyperliquid-dex/hyperliquid-python-sdk/blob/master/hyperliquid/utils/signing.py
 */
export const USD_SEND_SIGNATURE_CHAIN_ID = "0x66eee";

/**
 * The string that actually pins the action to an environment. This is the
 * replay guard, so it is derived from the network and never taken from a
 * caller.
 *
 * @source https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/exchange-endpoint
 */
export const HYPERLIQUID_CHAIN: Record<Network, "Mainnet" | "Testnet"> = {
  mainnet: "Mainnet",
  devnet: "Testnet",
};

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const PRIVATE_KEY_RE = /^(0x)?[0-9a-fA-F]{64}$/;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The EIP-712 struct that gets signed. `amount` is a decimal USDC string. */
export interface UsdSendMessage {
  hyperliquidChain: "Mainnet" | "Testnet";
  destination: string;
  amount: string;
  /** Milliseconds since the epoch. Must equal the request's `nonce`. */
  time: number;
}

export interface Eip712Domain {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: string;
}

/** `{r, s, v}` in the shape `/exchange` wants, with `v` as 27 or 28. */
export interface HyperliquidSignature {
  /** 32-byte zero-padded hex. */
  r: string;
  /** 32-byte zero-padded hex. */
  s: string;
  v: 27 | 28;
}

/** The `action` object, i.e. the signed message plus the two routing fields. */
export interface UsdSendAction extends UsdSendMessage {
  type: "usdSend";
  signatureChainId: string;
}

/** Body of the `/exchange` POST. */
export interface UsdSendRequest {
  action: UsdSendAction;
  /** Equal to `action.time`, always. */
  nonce: number;
  signature: HyperliquidSignature;
}

/**
 * Raw `/exchange` envelope. `response` is a human-readable string when
 * `status` is `"err"`, and an object when it is `"ok"`.
 */
export interface ExchangeResponse {
  status?: string;
  response?: unknown;
}

/** A signed, ready-to-POST `usdSend`. */
export interface SignedUsdSend {
  request: UsdSendRequest;
  /** The account that signed, derived from the key. Not sent on the wire. */
  sender: string;
  /** The EIP-712 digest, hex. Worth logging: it is what a rejection is about. */
  digest: string;
  domain: Eip712Domain;
}

export interface UsdSendResult {
  /** The `/exchange` response, verbatim and unparsed. Never discarded. */
  raw: unknown;
  /** Always `"ok"` — an `"err"` throws `UsdSendFailedError` instead. */
  status: "ok";
  /** Exactly what was signed and sent. */
  request: UsdSendRequest;
  sender: string;
  destination: string;
  /** What was sent, in base units. */
  amount: bigint;
  digest: string;
  /** The `preTransferCheck` that gated the send. `fee` is informational. */
  check: PreTransferCheck;
}

/**
 * `/exchange` answered `{"status":"err"}`.
 *
 * The server's message is the only diagnostic we get for a rejected action —
 * a bad digest, a stale nonce, an insufficient balance all arrive this way.
 * It is preserved verbatim in both the message and `detail.raw`.
 */
export class UsdSendFailedError extends Error {
  override readonly name = "UsdSendFailedError";
  constructor(
    message: string,
    readonly detail: {
      raw: unknown;
      request: UsdSendRequest;
      sender: string;
      digest: string;
    },
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Byte plumbing
// ---------------------------------------------------------------------------

/** keccak-256, the Ethereum one — not NIST SHA3-256, which pads differently. */
export function keccak256(bytes: Uint8Array): Uint8Array {
  return keccak_256(bytes);
}

export function toHex(bytes: Uint8Array): string {
  let out = "0x";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function hashUtf8(value: string): Uint8Array {
  return keccak_256(new TextEncoder().encode(value));
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Left-pad a non-negative integer into a 32-byte EIP-712 word. */
function word(value: bigint): Uint8Array {
  if (value < 0n) throw new HyperliquidError(`Cannot encode a negative word: ${value}`);
  if (value >= 1n << 256n) throw new HyperliquidError(`Word out of range: ${value}`);
  const out = new Uint8Array(32);
  let remaining = value;
  for (let i = 31; i >= 0 && remaining > 0n; i -= 1) {
    out[i] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** 32-byte word for a big-endian unsigned integer, zero-padded hex. */
function toPaddedHex(value: bigint): string {
  return `0x${value.toString(16).padStart(64, "0")}`;
}

// ---------------------------------------------------------------------------
// EIP-712 encoding
// ---------------------------------------------------------------------------

/** `keccak256(encodeType)` for the `usdSend` struct. */
export function usdSendTypeHash(): Uint8Array {
  return hashUtf8(USD_SEND_TYPE_STRING);
}

/** `keccak256(encodeData(domain))`, the EIP-712 domain separator. */
export function eip712DomainSeparator(domain: Eip712Domain): Uint8Array {
  if (!ADDRESS_RE.test(domain.verifyingContract)) {
    throw new HyperliquidError(
      `verifyingContract must be a 20-byte 0x address, got "${domain.verifyingContract}".`,
    );
  }
  return keccak_256(
    concatBytes(
      hashUtf8(EIP712_DOMAIN_TYPE_STRING),
      hashUtf8(domain.name),
      hashUtf8(domain.version),
      word(BigInt(domain.chainId)),
      // An `address` is right-aligned in its word, exactly like a uint160.
      word(BigInt(domain.verifyingContract)),
    ),
  );
}

/**
 * `keccak256(encodeData(message))`.
 *
 * Dynamic types (`string`) are encoded as the keccak of their contents;
 * `uint64` is left-padded to a full word. Both are EIP-712 §Definition of
 * encodeData, and getting either wrong is invisible until the server refuses.
 */
export function usdSendStructHash(message: UsdSendMessage): Uint8Array {
  if (!Number.isInteger(message.time) || message.time <= 0) {
    throw new HyperliquidError(`usdSend time must be a positive integer, got ${message.time}.`);
  }
  return keccak_256(
    concatBytes(
      usdSendTypeHash(),
      hashUtf8(message.hyperliquidChain),
      // The destination is hashed as the literal string sent on the wire, NOT
      // as 20 bytes: the field's declared type is `string`. Casing therefore
      // matters — lowercase it before signing, not after.
      hashUtf8(message.destination),
      hashUtf8(message.amount),
      word(BigInt(message.time)),
    ),
  );
}

/** The 32-byte digest an EVM wallet would sign: `keccak(0x1901 ‖ ds ‖ sh)`. */
export function usdSendDigest(message: UsdSendMessage, domain: Eip712Domain): Uint8Array {
  return keccak_256(
    concatBytes(
      new Uint8Array([0x19, 0x01]),
      eip712DomainSeparator(domain),
      usdSendStructHash(message),
    ),
  );
}

/**
 * The signing domain for a given `signatureChainId`.
 *
 * `chainId` is *derived* from the hex string rather than passed alongside it,
 * because the only thing the server checks is that the two agree.
 */
export function usdSendDomain(
  signatureChainId: string = USD_SEND_SIGNATURE_CHAIN_ID,
): Eip712Domain {
  if (!/^0x[0-9a-fA-F]{1,8}$/.test(signatureChainId)) {
    throw new HyperliquidError(
      `signatureChainId must be a short 0x hex chain id (e.g. "0x66eee"), got "${signatureChainId}".`,
    );
  }
  return {
    name: EIP712_DOMAIN_NAME,
    version: EIP712_DOMAIN_VERSION,
    chainId: Number.parseInt(signatureChainId, 16),
    verifyingContract: EIP712_VERIFYING_CONTRACT,
  };
}

// ---------------------------------------------------------------------------
// secp256k1
// ---------------------------------------------------------------------------

function normalisePrivateKey(privateKey: string): Uint8Array {
  if (!PRIVATE_KEY_RE.test(privateKey.trim())) {
    throw new HyperliquidError(
      "The relay signing key must be a 32-byte secp256k1 private key in hex. " +
        "This is an EVM key, not a Solana keypair — usdSend is signed with EIP-712.",
    );
  }
  return hexToBytes(privateKey.trim());
}

/** The EVM address of a private key: last 20 bytes of keccak(uncompressed pubkey). */
export function privateKeyToAddress(privateKey: string): string {
  const pub = secp256k1.getPublicKey(normalisePrivateKey(privateKey), false).slice(1);
  return toHex(keccak_256(pub).slice(12));
}

/**
 * Sign a 32-byte digest into the `{r, s, v}` shape `/exchange` expects.
 *
 * Two details that are easy to get wrong:
 *
 * - **`v` is `27 + recovery`**, not the recovery id itself and not EIP-155.
 * - **`s` must be in the lower half of the curve order.** `@noble/curves`
 *   normalises by default for secp256k1; we assert it rather than trust it,
 *   because a high-`s` signature is simply rejected.
 */
export function signDigest(digest: Uint8Array, privateKey: string): HyperliquidSignature {
  if (digest.length !== 32) {
    throw new HyperliquidError(`Expected a 32-byte digest, got ${digest.length} bytes.`);
  }
  const signature = secp256k1.sign(digest, normalisePrivateKey(privateKey));

  if (signature.hasHighS()) {
    throw new HyperliquidError("Refusing a high-s signature: Ethereum requires the low-s form.");
  }
  if (signature.recovery !== 0 && signature.recovery !== 1) {
    // Only reachable for an r >= curve order, which has never been observed.
    throw new HyperliquidError(
      `Recovery id ${signature.recovery} cannot be expressed as v = 27/28.`,
    );
  }

  return {
    r: toPaddedHex(signature.r),
    s: toPaddedHex(signature.s),
    v: signature.recovery === 0 ? 27 : 28,
  };
}

// ---------------------------------------------------------------------------
// Building and signing the action
// ---------------------------------------------------------------------------

export interface BuildUsdSendOptions {
  network: Network;
  /** The user's HyperCore account. */
  destination: string;
  /** Amount in USDC base units, per the repo-wide money convention. */
  amount: bigint;
  /** Nonce and `time`, in ms. Defaults to now. Inject for deterministic tests. */
  time?: number;
  /** Override only if you know why. See `USD_SEND_SIGNATURE_CHAIN_ID`. */
  signatureChainId?: string;
}

/**
 * Assemble the action without signing it.
 *
 * The base-units → decimal-string conversion happens here and nowhere else:
 * `/exchange` is the edge, and `amount` is a *signed* field, so the string in
 * the action and the string in the digest must come from the same expression.
 */
export function buildUsdSendAction(options: BuildUsdSendOptions): UsdSendAction {
  const { network, destination, amount } = options;
  const time = options.time ?? Date.now();
  const signatureChainId = options.signatureChainId ?? USD_SEND_SIGNATURE_CHAIN_ID;

  if (!ADDRESS_RE.test(destination)) {
    throw new HyperliquidError(
      `"${destination}" is not a 20-byte 0x address. A HyperCore destination must be an EVM address.`,
    );
  }
  if (amount <= 0n) {
    throw new HyperliquidError(`usdSend amount must be positive, got ${amount} base units.`);
  }

  return {
    type: "usdSend",
    hyperliquidChain: HYPERLIQUID_CHAIN[network],
    signatureChainId,
    // Lowercased deliberately: `destination` is signed as a string, so the
    // checksummed and the lowercase form are two different signatures.
    destination: destination.toLowerCase(),
    amount: baseUnitsToUsdc(amount),
    time,
  };
}

/**
 * Build and sign, without touching the network.
 *
 * Separate from `usdSend` on purpose: this is the piece unit tests pin against
 * a known-answer vector, and the piece a spike can use to probe a destination
 * the product-level gate would refuse.
 */
export function signUsdSend(options: BuildUsdSendOptions & { privateKey: string }): SignedUsdSend {
  const action = buildUsdSendAction(options);
  const domain = usdSendDomain(action.signatureChainId);

  const message: UsdSendMessage = {
    hyperliquidChain: action.hyperliquidChain,
    destination: action.destination,
    amount: action.amount,
    time: action.time,
  };

  const digest = usdSendDigest(message, domain);

  return {
    request: {
      action,
      // `time` and `nonce` must match exactly; one expression, no chance to drift.
      nonce: action.time,
      signature: signDigest(digest, options.privateKey),
    },
    sender: privateKeyToAddress(options.privateKey),
    digest: toHex(digest),
    domain,
  };
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

export interface ExchangeRequestOptions {
  network: Network;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * POST a signed action to `/exchange` and return the body verbatim.
 *
 * Deliberately **not** retried. The action carries a nonce, and a retry on a
 * timeout is a request we cannot tell apart from a success we did not see.
 * Callers that need to know re-read the balance instead — that is step 6.
 *
 * Mirrors `infoRequest` rather than reusing it: the info endpoint is a
 * read-only query helper, and collapsing a money-moving POST into it would
 * make it very easy to accidentally give the write path retry semantics.
 */
export async function postExchange(
  body: UsdSendRequest,
  options: ExchangeRequestOptions,
): Promise<unknown> {
  const { network, fetchImpl = fetch, timeoutMs = 10_000 } = options;
  const url = `${HYPERLIQUID_API_URL[network]}/exchange`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const text = await response.text();

    if (!response.ok) {
      throw new HyperliquidError(
        `Hyperliquid exchange request failed: ${response.status} ${response.statusText} ` +
          `(${url}, type=${body.action.type}). Body: ${text}`,
      );
    }

    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new HyperliquidError(`Hyperliquid exchange returned a non-JSON body (${url}): ${text}`);
    }
  } catch (error) {
    if (error instanceof HyperliquidError) throw error;
    if (error instanceof Error && error.name === "AbortError") {
      throw new HyperliquidError(
        `Hyperliquid exchange request timed out after ${timeoutMs}ms (${url}). ` +
          "The action may still have been accepted — check the destination balance " +
          "before retrying, because a second send with a fresh nonce would send twice.",
      );
    }
    throw new HyperliquidError(
      `Hyperliquid exchange request errored: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Step 7
// ---------------------------------------------------------------------------

export interface UsdSendOptions extends BuildUsdSendOptions {
  /** The relay's EVM private key. Held only by the orchestrator. */
  privateKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Forward USDC from the relay to the user's own HyperCore account.
 *
 * Gated on `preTransferCheck`, which is *not* routed through
 * `preflightRecipient` even though they ask overlapping questions. Three
 * reasons, all of which would make the reuse wrong:
 *
 *   1. `preflightRecipient` deliberately queries the **mainnet** info API on a
 *      devnet run, because Circle's sandbox enforces mainnet existence. No
 *      Circle here — a testnet `usdSend` credits a *testnet* account, so the
 *      existence question is about the network we are actually sending on.
 *   2. It passes the recipient as its own `source`. We have a real sender, and
 *      naming it is what makes the returned `fee` meaningful.
 *   3. Its failure text explains that a CCTP burn would be lost. Accurate for
 *      step 5, misleading here: this is a readable error, not a silent burn.
 *
 * The gate itself has no bypass. A `usdSend` to a non-existent account is a
 * question OQ-5 answers with a spike, not something the product flow guesses at.
 */
export async function usdSend(options: UsdSendOptions): Promise<UsdSendResult> {
  const { network, destination, amount, privateKey } = options;

  if (network === "mainnet") {
    // The encoding is network-agnostic and tested for both, but nothing in this
    // pipeline has ever run on mainnet, and OQ-6 (no escape hatch when the
    // orchestrator dies mid-flow) blocks a mainnet run regardless. Refusing
    // here is cheaper than discovering it with the user's money.
    throw new HyperliquidError(
      "usdSend is testnet-only for now. The action would be identical apart from " +
        `hyperliquidChain: "Mainnet" — signatureChainId is not a network selector — ` +
        "but step 7 has never been exercised against mainnet and OQ-6 is still open. " +
        "Record a mainnet run in docs/03-open-questions.md before removing this guard.",
    );
  }

  const sender = privateKeyToAddress(privateKey);

  if (sender === destination.toLowerCase()) {
    // A relay configured as its own destination would "succeed" and move
    // nothing, which reads as a working flow with the funds still in the pool.
    throw new HyperliquidError(
      `Refusing to forward ${sender} to itself. The relay key and the user's ` +
        "destination must be different accounts — check the relay configuration.",
    );
  }

  const check = await preTransferCheck(destination, {
    network,
    source: sender,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });

  if (check.isSanctioned) {
    throw new PreflightFailedError(
      `${destination} is flagged as sanctioned by Hyperliquid. Refusing to forward.`,
      { address: destination, network, check },
    );
  }

  if (!check.userExists) {
    throw new PreflightFailedError(
      `${destination} does not exist on Hyperliquid testnet. Refusing to forward.\n\n` +
        "Under ADR-0008 the destination is the user's own trading account, so a " +
        "missing one means a mistyped address — the single input that turns this " +
        "flow into a loss. The funds are still in the relay account and can be " +
        "forwarded again once the address is corrected.\n\n" +
        "If you are deliberately probing what usdSend does to a fresh address, " +
        "that is OQ-5: use signUsdSend + postExchange from a spike, not this " +
        "function.",
      { address: destination, network, check },
    );
  }

  const signed = signUsdSend(options);
  const raw = await postExchange(signed.request, {
    network,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });

  const envelope = (raw ?? {}) as ExchangeResponse;

  if (envelope.status !== "ok") {
    // Never swallowed. The server's own words are the only diagnostic there is.
    const detail =
      typeof envelope.response === "string"
        ? envelope.response
        : JSON.stringify(envelope.response ?? raw);
    throw new UsdSendFailedError(
      `Hyperliquid refused the usdSend: ${detail}\n\n` +
        `sent ${baseUnitsToUsdc(amount)} USDC from ${sender} to ${destination}, ` +
        `nonce ${signed.request.nonce}, digest ${signed.digest}.\n` +
        "The relay still holds the funds — nothing moved.",
      { raw, request: signed.request, sender, digest: signed.digest },
    );
  }

  return {
    raw,
    status: "ok",
    request: signed.request,
    sender,
    destination: signed.request.action.destination,
    amount,
    digest: signed.digest,
    check,
  };
}
