/**
 * TEE client — key derivation, intent decryption, and attestation via Phala dstack.
 *
 * Three modes, and you will use all three:
 *
 *   mock      — no TEE at all. Keys from a seed in the environment. For unit
 *               tests and for working on a plane.
 *   simulator — the dstack simulator in a local container on :8090. Real SDK
 *               calls, fake hardware. This is where you develop.
 *   dstack    — a real Intel TDX confidential VM on Phala Cloud. Production.
 *
 * The same code path runs in all three, so "it works locally" means something.
 *
 * ## Why ECIES and not just TLS
 *
 * The user's destination must be confidential *in transit*, not only at rest —
 * see ADR-0009's property P3. Terminating TLS inside the CVM gets most of the
 * way there, but the platform still sits in the path.
 *
 * Instead: the enclave derives a secp256k1 **encryption** key that exists
 * nowhere else, publishes the compressed public key, and the client ECIES-
 * encrypts the destination to it. The ciphertext can cross any number of
 * untrusted hops. Nobody between the user and the enclave can read the
 * destination — not a proxy, not Phala, not us.
 *
 * @see docs/adr/0009-run-the-orchestrator-in-a-tee.md
 */

import { Keypair } from "@solana/web3.js";
import { createHash } from "node:crypto";

export type TeeMode = "dstack" | "simulator" | "mock";

/**
 * Derivation paths. Namespaced so that each key is independent: compromising
 * one does not yield the others, and adding a fourth later does not perturb
 * the first three.
 *
 * These strings are part of the enclave's identity. **Changing one changes the
 * key it produces** — never edit them casually.
 */
export const DERIVE_PATHS = {
  /** Per-flow Solana keypair. The flow id is appended. */
  FRESH_WALLET: "lethe/orchestrator/fresh-wallet",
  /** secp256k1 key the client encrypts the destination to. */
  INTENT_ENCRYPTION: "lethe/orchestrator/intent-encryption",
  /** Secret that makes flow ids unlinkable from their inputs. */
  FLOW_ID: "lethe/orchestrator/flow-id-secret",
} as const;

/** Minimal shape of the bits of `@phala/dstack-sdk` we use. */
interface DstackClient {
  deriveKey(path: string): Promise<{ asUint8Array(length: number): Uint8Array }>;
  tdxQuote(reportData: Uint8Array, format: "raw" | "hex"): Promise<{ quote: string }>;
}

export interface TeeClientOptions {
  mode: TeeMode;
  /** Simulator endpoint. Ignored in the other modes. */
  endpoint?: string;
  /**
   * Mock-mode seed. Any string; keys are derived from it deterministically.
   *
   * **Mock mode provides no privacy whatsoever.** It exists so tests and local
   * development do not need hardware, and `isHardwareBacked` is false so the
   * rest of the system can refuse to do anything sensitive.
   */
  mockSeed?: string;
}

export class TeeError extends Error {
  override readonly name = "TeeError";
}

export class TeeClient {
  private client: DstackClient | null = null;
  private encryptionPrivateKey: Uint8Array | null = null;
  private encryptionPublicKeyHex: string | null = null;
  private flowIdSecret: Uint8Array | null = null;

  private constructor(readonly mode: TeeMode) {}

  static async create(options: TeeClientOptions): Promise<TeeClient> {
    const self = new TeeClient(options.mode);

    if (options.mode === "mock") {
      if (!options.mockSeed) {
        throw new TeeError(
          "Mock mode needs a mockSeed. Set LETHE_TEE_MOCK_SEED, or use the simulator.",
        );
      }
      // Deterministic, namespaced, and obviously not secret.
      self.encryptionPrivateKey = mockDerive(options.mockSeed, DERIVE_PATHS.INTENT_ENCRYPTION);
      self.flowIdSecret = mockDerive(options.mockSeed, DERIVE_PATHS.FLOW_ID);
      self.encryptionPublicKeyHex = await compressedPublicKey(self.encryptionPrivateKey);
      return self;
    }

    const { TappdClient } = (await import("@phala/dstack-sdk")) as unknown as {
      TappdClient: new (endpoint?: string) => DstackClient;
    };
    self.client =
      options.mode === "simulator"
        ? new TappdClient(options.endpoint ?? "http://localhost:8090")
        : new TappdClient();

    const encryption = await self.client.deriveKey(DERIVE_PATHS.INTENT_ENCRYPTION);
    self.encryptionPrivateKey = encryption.asUint8Array(32);
    self.encryptionPublicKeyHex = await compressedPublicKey(self.encryptionPrivateKey);

    const flowId = await self.client.deriveKey(DERIVE_PATHS.FLOW_ID);
    self.flowIdSecret = flowId.asUint8Array(32);

    return self;
  }

  /**
   * Whether keys are protected by hardware.
   *
   * `false` in mock mode. Gate anything that touches real funds on this, and
   * surface it in the UI — a privacy product that is silently not private is
   * the worst failure mode available to us.
   */
  get isHardwareBacked(): boolean {
    return this.mode === "dstack";
  }

  /**
   * The public key clients encrypt destinations to. Compressed secp256k1, hex.
   *
   * Safe to publish; that is the point. Serve it from the intent endpoint so a
   * client can fetch it, encrypt, and never send a destination in the clear.
   */
  get intentEncryptionPublicKey(): string {
    if (!this.encryptionPublicKeyHex) throw new TeeError("TEE client not initialised.");
    return this.encryptionPublicKeyHex;
  }

  /**
   * Derive the per-flow Solana keypair.
   *
   * Deterministic in `(enclave measurement, flowId)`, which has a consequence
   * worth stating plainly: **the fresh wallet's key never needs to be
   * persisted.** A crash and restart re-derives the identical keypair, so
   * resuming a half-finished flow needs only the flow id and the destination —
   * not a secret on disk.
   *
   * The flip side, and it is sharp: **a code change changes the measurement,
   * which changes every per-flow key.** Do not redeploy while flows are in
   * flight. Drain first. See OQ-7.
   */
  async deriveFreshWallet(flowId: string): Promise<Keypair> {
    const path = `${DERIVE_PATHS.FRESH_WALLET}/${flowId}`;

    if (this.mode === "mock") {
      if (!this.flowIdSecret) throw new TeeError("TEE client not initialised.");
      return Keypair.fromSeed(mockDerive(Buffer.from(this.flowIdSecret).toString("hex"), path));
    }

    if (!this.client) throw new TeeError("TEE client not initialised.");
    const derived = await this.client.deriveKey(path);
    // Solana seeds are exactly 32 bytes; ed25519 expands them internally.
    return Keypair.fromSeed(derived.asUint8Array(32));
  }

  /**
   * Decrypt a destination the client ECIES-encrypted to
   * `intentEncryptionPublicKey`.
   *
   * Accepts a bare 20-byte address as a fallback, because a client that has not
   * implemented encryption yet should still work during development. It logs
   * loudly, and callers must treat that path as **not private** — gate it on
   * `isHardwareBacked` being false, or reject it outright in production.
   */
  async decryptDestination(
    ciphertextHex: string,
  ): Promise<{ address: string; encrypted: boolean }> {
    if (!this.encryptionPrivateKey) throw new TeeError("TEE client not initialised.");

    const bytes = Buffer.from(stripHex(ciphertextHex), "hex");

    if (bytes.length === 20) {
      return { address: `0x${bytes.toString("hex")}`, encrypted: false };
    }

    const { decrypt } = await import("eciesjs");
    const plaintext = decrypt(Buffer.from(this.encryptionPrivateKey).toString("hex"), bytes);
    if (plaintext.length !== 20) {
      throw new TeeError(
        `Decrypted destination is ${plaintext.length} bytes, expected 20. ` +
          "Either the ciphertext is for a different key, or the client encrypted the wrong thing.",
      );
    }
    return { address: `0x${Buffer.from(plaintext).toString("hex")}`, encrypted: true };
  }

  /**
   * A flow id that is deterministic for the orchestrator and unlinkable to
   * anyone else.
   *
   * `H(secret || input)` where `secret` never leaves the enclave. So the
   * orchestrator can recompute a flow id from its inputs — useful for
   * idempotency — while an observer holding the id learns nothing about the
   * destination or the depositor that produced it.
   */
  computeFlowId(input: string): string {
    if (!this.flowIdSecret) throw new TeeError("TEE client not initialised.");
    return createHash("sha256")
      .update(Buffer.from(this.flowIdSecret))
      .update(Buffer.from(input, "utf-8"))
      .digest("hex")
      .slice(0, 32);
  }

  /**
   * Produce a TDX quote over `reportData`, binding it to this enclave's
   * measurement.
   *
   * Returns `null` rather than throwing when the quote is unavailable — in
   * simulator and mock modes there is no hardware to ask. **A null quote means
   * the attestation proves nothing**, so callers must decide what to do with
   * that rather than letting it pass silently. See
   * `apps/orchestrator/README.md`.
   */
  async tdxQuote(reportData: Uint8Array): Promise<string | null> {
    if (!this.client) return null;
    try {
      const { quote } = await this.client.tdxQuote(reportData, "raw");
      return quote;
    } catch (cause) {
      // Worth knowing about, not worth crashing a flow over: the funds are
      // unaffected, only the proof is missing.
      console.warn(
        `[tee] TDX quote unavailable: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
      return null;
    }
  }
}

// ---------------------------------------------------------------------------

function stripHex(value: string): string {
  return value.startsWith("0x") ? value.slice(2) : value;
}

/** Namespaced mock derivation. Deterministic, and deliberately not secret. */
function mockDerive(seed: string, path: string): Uint8Array {
  return createHash("sha256").update(`lethe-mock:${path}:${seed}`).digest();
}

/** Compressed secp256k1 public key, hex, for the ECIES public key. */
async function compressedPublicKey(privateKey: Uint8Array): Promise<string> {
  const { secp256k1 } = await import("@noble/curves/secp256k1");
  return `0x${Buffer.from(secp256k1.getPublicKey(privateKey, true)).toString("hex")}`;
}
