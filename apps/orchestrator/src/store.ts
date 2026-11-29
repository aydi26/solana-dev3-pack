/**
 * The durable flow store. **Persist before you act.**
 *
 * This is OQ-6 candidate (1) and it is mandatory, not optional: after the user
 * signs the redistribute at step 3, the USDC sits in a wallet only this service
 * can reach. A crash between steps 3 and 7 must be recoverable, and the only
 * thing that makes it recoverable is a record on disk written *before* each
 * step rather than after it.
 *
 * ## Why a directory of JSON files and not SQLite
 *
 * `node:sqlite` would be the obvious choice, but it landed in Node 22.5 and this
 * service ships on `node:20-alpine` (see the Dockerfile — the image hash is part
 * of the enclave measurement, so changing the base image is not a free
 * decision). A JSON file per flow, written atomically, satisfies the actual
 * requirement: the README asks for **durable**, not scalable.
 *
 * One file per flow rather than one file for all flows, because a torn write
 * then damages one flow instead of every flow, and because the write stays
 * small no matter how many flows have accumulated.
 *
 * Atomicity is write-to-temp, `fsync`, `rename`. `rename` over an existing path
 * is atomic on POSIX and on Windows (libuv uses `MoveFileExW` with
 * `MOVEFILE_REPLACE_EXISTING`), so a reader never sees a half-written record.
 *
 * ## What is NOT in here
 *
 * **No keypair.** The fresh wallet is derived at
 * `lethe/orchestrator/fresh-wallet/<flowId>`, so a restart re-derives the
 * identical key from the flow id alone. There is no secret on disk, nothing to
 * leak, and nothing for a user to lose. That is the single biggest improvement
 * ADR-0009 made to OQ-6.
 *
 * **No depositor.** The orchestrator is never told which wallet funded the
 * pool — it only ever learns the destination. So the mapping this product
 * exists to hide is not merely absent from these files, it is *unrepresentable*
 * in them.
 */

import { mkdir, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Network } from "@lethe/config";
import type { FundsLocation, Step } from "@lethe/core";
import type { Settlement } from "./config.js";
import { logger } from "./log.js";

/** The three statuses the API exposes. Deliberately no fourth. */
export type FlowStatus = "running" | "done" | "failed";

export type StepPhase = "started" | "succeeded" | "failed";

/**
 * One attempt at one step. The idempotency ledger.
 *
 * `started` is written to disk *before* the external call, which is what makes
 * "did we already do this?" answerable after a crash instead of a guess.
 */
export interface StepRecord {
  step: Step;
  phase: StepPhase;
  startedAt: string;
  finishedAt?: string;
  signature?: string;
  detail?: string;
}

export interface FlowQuote {
  /** Maximum CCTP fee committed to, base units as a string. */
  maxFee: string;
  /** Amount landing on HyperEVM before Hyperliquid's own fees, base units. */
  netAmount: string;
  /** What the user should actually see credited, base units. */
  estimatedCredited: string;
}

export interface FlowRecord {
  /** Record format, so a future change can migrate rather than crash. */
  schema: 1;
  flowId: string;
  network: Network;
  /** Gross amount, base units as a string so JSON never rounds it. */
  amount: string;
  /** The user's HyperCore account, decrypted. Never paired with a depositor. */
  destination: string;
  /** False means the client sent a bare address — that path is NOT private. */
  destinationWasEncrypted: boolean;
  /** Relay from the pre-activated pool that receives the bridge. */
  relay: string;
  /** Fresh wallet pubkey. Public, and re-derivable from `flowId`. */
  freshWallet: string;
  destinationDex: number;
  quote: FlowQuote;
  /**
   * Relay balance before the burn, base units. Captured and persisted *before*
   * step 5, because step 6 waits for an increase rather than an absolute value —
   * and a relay that is reused across flows always has a non-zero balance.
   */
  relayBaseline?: string;
  /**
   * Which route this flow runs on, fixed at INTENT. Absent on records written
   * before the filler route existed, which were all CCTP. Read from the record,
   * never from the process config, so a restart under a different
   * `LETHE_SETTLEMENT` cannot replay a flow down the other route.
   */
  settlement?: Settlement;
  /**
   * Filler route only: where MagicBlock delivers. `fresh` (or absent) — the
   * fresh wallet, which then SETTLEs to the filler; `direct` — the filler's
   * own Solana account, no SETTLE. Fixed at INTENT, like `settlement`.
   */
  fillerDelivery?: "fresh" | "direct";
  /**
   * Direct delivery: the filler's USDC balance on Solana, base units, read
   * just before the user's transfer is sent. Step 4 waits for an increase of
   * the amount over it — the filler's account is shared, so an absolute
   * balance proves nothing.
   */
  fillerBaseline?: string;
  /** The step the flow has reached. */
  step: Step;
  status: FlowStatus;
  fundsLocation: FundsLocation;
  /** Step name → transaction signature or submission id. */
  signatures: Record<string, string>;
  /** Append-only attempt log, keyed by `flowId` + step. */
  steps: StepRecord[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
  /** After this, the fresh wallet should not be redistributed to. */
  expiresAt: string;
}

/**
 * Whether a step may be retried blind after a crash left it in doubt.
 *
 * `repeatable` steps are reads — replaying them costs nothing. `once` steps
 * submit a transaction or move money, and replaying one after an ambiguous
 * crash could burn twice. For those, "we started it and never recorded an
 * outcome" is a stop-and-look-at-it condition, not a retry condition. That is
 * the honest reading of requirement 7: `start` called twice must not bridge
 * twice, and neither must a restart.
 */
const STEP_SAFETY: Partial<Record<Step, "once" | "repeatable">> = {
  redistribute: "repeatable",
  unshield: "once",
  bridge: "once",
  poll: "repeatable",
  forward: "once",
};

/**
 * On the filler route, step 4 submits nothing: it waits for MagicBlock's
 * delivery to the fresh wallet. A crash in the middle of a read is not a
 * reason to stop a flow for a human.
 */
const FILLER_STEP_SAFETY: Partial<Record<Step, "once" | "repeatable">> = {
  ...STEP_SAFETY,
  unshield: "repeatable",
};

export function settlementOf(record: Pick<FlowRecord, "settlement">): Settlement {
  return record.settlement ?? "cctp";
}

/** The route an orchestrator runs. A config written before the field existed is CCTP. */
export function configuredSettlement(config: { settlement?: Settlement }): Settlement {
  return config.settlement ?? "cctp";
}

export function isDirectDelivery(
  record: Pick<FlowRecord, "settlement" | "fillerDelivery">,
): boolean {
  return settlementOf(record) === "filler" && record.fillerDelivery === "direct";
}

export function stepSafety(step: Step, settlement: Settlement): "once" | "repeatable" {
  const table = settlement === "filler" ? FILLER_STEP_SAFETY : STEP_SAFETY;
  return table[step] ?? "once";
}

export type StepClaim =
  /** Nothing has run. A `started` record is on disk; go ahead. */
  | { outcome: "claimed" }
  /** Already finished successfully. Skip it. */
  | { outcome: "already-done"; signature?: string }
  /** This process is running it right now. Do not start a second one. */
  | { outcome: "in-progress" }
  /** A previous process started it and never finished. A human must look. */
  | { outcome: "in-doubt"; startedAt: string };

export class FlowStore {
  private readonly records = new Map<string, FlowRecord>();
  /** Steps claimed by *this* process, so a restart is distinguishable. */
  private readonly inFlight = new Set<string>();
  private writes: Promise<unknown> = Promise.resolve();

  private constructor(private readonly dir: string) {}

  /** Open (creating if needed) and load every record into memory. */
  static async open(dir: string): Promise<FlowStore> {
    const store = new FlowStore(dir);
    await mkdir(dir, { recursive: true });

    const entries = await readdir(dir);
    for (const entry of entries) {
      if (!entry.endsWith(".json")) continue;
      const path = join(dir, entry);
      try {
        const record = JSON.parse(await readFile(path, "utf-8")) as FlowRecord;
        if (record?.flowId && record.schema === 1) {
          store.records.set(record.flowId, record);
        } else {
          logger.warn(`Skipping ${entry}: not a schema-1 flow record.`);
        }
      } catch (cause) {
        // A torn or hand-edited file must not stop the service from starting —
        // the other flows still need driving.
        logger.warn(`Skipping unreadable flow record ${entry}.`, { cause });
      }
    }

    logger.info(`Flow store open at ${dir}`, { flows: store.records.size });
    return store;
  }

  list(): FlowRecord[] {
    return [...this.records.values()];
  }

  get(flowId: string): FlowRecord | undefined {
    return this.records.get(flowId);
  }

  /** Create a record and get it onto disk before the caller acts on it. */
  async create(record: FlowRecord): Promise<FlowRecord> {
    if (this.records.has(record.flowId)) {
      throw new Error(`Flow ${record.flowId} already exists.`);
    }
    this.records.set(record.flowId, record);
    await this.persist(record);
    return record;
  }

  /**
   * Mutate a record and persist it. The mutation runs on a copy, so a throwing
   * mutator cannot leave a half-updated record in memory.
   */
  async update(flowId: string, mutate: (record: FlowRecord) => void): Promise<FlowRecord> {
    const current = this.records.get(flowId);
    if (!current) throw new Error(`Flow ${flowId} not found.`);

    const next: FlowRecord = structuredClone(current);
    mutate(next);
    next.updatedAt = new Date().toISOString();

    this.records.set(flowId, next);
    await this.persist(next);
    return next;
  }

  /**
   * Claim a step, writing the claim to disk before returning.
   *
   * This is the idempotency primitive: every external action is keyed on
   * `flowId` + step, and the only way to perform one is to hold a `claimed`
   * outcome. Call it twice and the second call tells you what already happened
   * instead of doing it again.
   */
  async claimStep(flowId: string, step: Step): Promise<StepClaim> {
    const record = this.records.get(flowId);
    if (!record) throw new Error(`Flow ${flowId} not found.`);

    const last = findLast(record.steps, (entry) => entry.step === step);

    if (last?.phase === "succeeded") {
      return last.signature
        ? { outcome: "already-done", signature: last.signature }
        : { outcome: "already-done" };
    }

    if (last?.phase === "started") {
      if (this.inFlight.has(key(flowId, step))) return { outcome: "in-progress" };
      // Started by a process that is no longer here.
      if (stepSafety(step, settlementOf(record)) === "once") {
        return { outcome: "in-doubt", startedAt: last.startedAt };
      }
    }

    this.inFlight.add(key(flowId, step));
    await this.update(flowId, (next) => {
      next.step = step;
      next.status = "running";
      next.error = null;
      next.steps.push({ step, phase: "started", startedAt: new Date().toISOString() });
    });
    return { outcome: "claimed" };
  }

  /** Record a successful step and advance the flow. */
  async completeStep(
    flowId: string,
    step: Step,
    patch: {
      signature?: string;
      fundsLocation?: FundsLocation;
      detail?: string;
      status?: FlowStatus;
    } = {},
  ): Promise<FlowRecord> {
    this.inFlight.delete(key(flowId, step));
    return this.update(flowId, (next) => {
      const entry = findLast(next.steps, (candidate) => candidate.step === step);
      if (entry) {
        entry.phase = "succeeded";
        entry.finishedAt = new Date().toISOString();
        if (patch.signature) entry.signature = patch.signature;
        if (patch.detail) entry.detail = patch.detail;
      }
      next.step = step;
      next.status = patch.status ?? "running";
      next.error = null;
      if (patch.signature) next.signatures[step] = patch.signature;
      if (patch.fundsLocation) next.fundsLocation = patch.fundsLocation;
    });
  }

  /** Record a failed step. The flow stops; `fundsLocation` says where to look. */
  async failStep(
    flowId: string,
    step: Step,
    reason: string,
    fundsLocation?: FundsLocation,
  ): Promise<FlowRecord> {
    this.inFlight.delete(key(flowId, step));
    return this.update(flowId, (next) => {
      const entry = findLast(next.steps, (candidate) => candidate.step === step);
      if (entry) {
        entry.phase = "failed";
        entry.finishedAt = new Date().toISOString();
        entry.detail = reason;
      }
      next.step = step;
      next.status = "failed";
      next.error = reason;
      if (fundsLocation) next.fundsLocation = fundsLocation;
    });
  }

  /**
   * Put a failed flow back to running, so `start` will drive it again.
   *
   * Only for a failure at a step that is safe to repeat — the caller checks
   * that. The failed attempt stays in the ledger; the next claim appends.
   */
  async reopen(flowId: string): Promise<FlowRecord> {
    return this.update(flowId, (next) => {
      next.status = "running";
      next.error = null;
    });
  }

  /** Has this step already succeeded? Used by resume to find the entry point. */
  hasSucceeded(flowId: string, step: Step): boolean {
    const record = this.records.get(flowId);
    if (!record) return false;
    return record.steps.some((entry) => entry.step === step && entry.phase === "succeeded");
  }

  /** A step this process started and never finished — only meaningful on boot. */
  inDoubtStep(flowId: string): StepRecord | undefined {
    const record = this.records.get(flowId);
    if (!record) return undefined;
    for (const step of ["unshield", "bridge", "forward"] as const) {
      if (stepSafety(step, settlementOf(record)) !== "once") continue;
      const last = findLast(record.steps, (entry) => entry.step === step);
      if (last?.phase === "started" && !this.inFlight.has(key(flowId, step))) return last;
    }
    return undefined;
  }

  // -------------------------------------------------------------------------
  // Durability
  // -------------------------------------------------------------------------

  private persist(record: FlowRecord): Promise<void> {
    const path = join(this.dir, `${record.flowId}.json`);
    const body = `${JSON.stringify(record, null, 2)}\n`;
    // Serialise writes: one process, one queue, no interleaved temp files.
    const next = this.writes.then(
      () => writeFileAtomic(path, body),
      () => writeFileAtomic(path, body),
    );
    this.writes = next.catch(() => undefined);
    return next;
  }

  /**
   * Resolve once every write queued so far has landed on disk.
   *
   * Most writes are driven by background work: `FlowEngine.start` is
   * deliberately fire-and-forget, so a step can record its outcome and return
   * while `writeFileAtomic` is still renaming its temp file into place. A
   * caller that is about to remove this directory — or exit the process —
   * has to wait, or the rename lands in a directory that no longer exists
   * (`ENOENT`) and the removal trips over a temp file that appeared halfway
   * through it (`ENOTEMPTY`).
   *
   * A queued write can queue another, so this settles the chain rather than
   * awaiting it once. The bound is a safety net, not an expectation: the
   * queue is one deep per step in practice.
   */
  async drain(): Promise<void> {
    for (let settled = 0; settled < 20; settled += 1) {
      const pending = this.writes;
      await pending;
      if (this.writes === pending) return;
    }
    await this.writes;
  }
}

function key(flowId: string, step: Step): string {
  return `${flowId}:${step}`;
}

function findLast<T>(items: T[], predicate: (item: T) => boolean): T | undefined {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item !== undefined && predicate(item)) return item;
  }
  return undefined;
}

/**
 * Write-to-temp, fsync, rename.
 *
 * The `fsync` is the part people skip. Without it `rename` can land before the
 * data does, and a power loss leaves a correctly-named empty file — which is
 * worse than no file at all, because it reads as "this flow had no steps".
 */
export async function writeFileAtomic(path: string, contents: string): Promise<void> {
  const temp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  const handle = await open(temp, "w");
  try {
    await handle.writeFile(contents, "utf-8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temp, path);
  } catch (cause) {
    await unlink(temp).catch(() => undefined);
    throw cause;
  }
}
