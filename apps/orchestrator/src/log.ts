/**
 * Logging, and the one rule that governs it.
 *
 * **`(depositor, destination)` must never appear together in a log line.** That
 * pair is exactly what the chain cannot see and exactly what this product
 * exists to hide. A log file that contains it defeats the whole thing, and it
 * does so silently — nothing fails, you just no longer have a privacy product.
 *
 * Policy alone is not enough here, because the dangerous value arrives inside
 * error messages written by other packages (`PreflightFailedError` quotes the
 * address; so does `BridgeError`). So this module *enforces* the rule rather
 * than asking callers to remember it:
 *
 *   - every string that goes out is passed through `redact`, which strips EVM
 *     addresses and long hex blobs (ciphertexts, private keys, TDX quotes);
 *   - structured fields whose *name* suggests a party or a secret are withheld
 *     wholesale, by name, before the value is even looked at;
 *   - we log `flowId` and `step`. A flow id is `H(enclave secret || inputs)`, so
 *     it identifies a flow to us and reveals nothing to anyone else.
 *
 * Stack traces are deliberately not emitted. Our errors are `LetheError`
 * subclasses that already name the step, so a stack adds frames and risks
 * carrying an interpolated address along with them.
 *
 * **There is no telemetry here and there must never be.** No analytics, no
 * error-reporting SaaS, no remote sink of any kind: output goes to stdout and
 * stops there. A privacy service that phones home with transfer metadata is a
 * joke. See `apps/orchestrator/README.md` requirements 2 and 3, and ADR-0009
 * requirement 5 — the enclave protects us from the host, not from our own
 * `console.log`.
 */

import type { Step } from "@lethe/core";

/** Any 20-byte `0x` address: a HyperCore destination or a relay. */
const EVM_ADDRESS = /0x[0-9a-fA-F]{40}/g;

/**
 * Any long run of hex. Catches ECIES ciphertexts, secp256k1 private keys, and
 * TDX quotes. Flow ids are 32 hex characters and therefore survive, which is
 * intentional — they are the handle we *want* in the logs.
 */
const HEX_BLOB = /\b(?:0x)?[0-9a-fA-F]{64,}\b/g;

/**
 * Field names that are withheld by name rather than by value.
 *
 * Belt and braces: `redact` would catch a destination's *shape*, but a field
 * called `destination` is never something we want in a log line regardless of
 * what it happens to contain.
 */
const WITHHELD_FIELDS = new Set([
  "destination",
  "recipient",
  "depositor",
  "owner",
  "from",
  "to",
  "address",
  "relay",
  "key",
  "privatekey",
  "secretkey",
  "seed",
  "mnemonic",
  "ciphertext",
  "token",
  "authorization",
]);

export type LogFields = Record<string, unknown>;

/**
 * Strip the two shapes that can carry a party identity or a secret.
 *
 * Long blobs go first: a secp256k1 private key is 64 hex characters, and if the
 * 40-character address pattern ran first it would eat the front of one and
 * leave the tail in the log.
 */
export function redact(value: string): string {
  return value.replace(HEX_BLOB, "<redacted>").replace(EVM_ADDRESS, "0x<redacted>");
}

/** Normalise and redact structured fields. Withheld names never reach output. */
export function redactFields(fields: LogFields): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    out[key] = WITHHELD_FIELDS.has(key.toLowerCase()) ? "<withheld>" : redact(stringify(value));
  }
  return out;
}

function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Error) return value.message;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return "<unserialisable>";
  }
}

type Level = "info" | "warn" | "error";

/** Render one line. Exported so the formatting is unit-testable. */
export function formatLine(level: Level, message: string, fields: LogFields = {}): string {
  const safe = redactFields(fields);
  const tail = Object.entries(safe)
    .map(([key, value]) => `${key}=${value.includes(" ") ? JSON.stringify(value) : value}`)
    .join(" ");
  return `[lethe] ${level} ${redact(message)}${tail ? ` ${tail}` : ""}`;
}

function emit(level: Level, message: string, fields?: LogFields): void {
  const line = formatLine(level, message, fields);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const logger = {
  info(message: string, fields?: LogFields): void {
    emit("info", message, fields);
  },
  warn(message: string, fields?: LogFields): void {
    emit("warn", message, fields);
  },
  error(message: string, fields?: LogFields): void {
    emit("error", message, fields);
  },
  /** The only shape used on the money path: a flow id, a step, and a message. */
  flow(flowId: string, step: Step, message: string, fields?: LogFields): void {
    emit("info", message, { flow: flowId, step, ...fields });
  },
  flowError(flowId: string, step: Step, message: string, fields?: LogFields): void {
    emit("error", message, { flow: flowId, step, ...fields });
  },
};

/** Error message, never a stack. See the module doc. */
export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
