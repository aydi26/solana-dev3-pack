import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FlowStore, writeFileAtomic, type FlowRecord } from "./store.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lethe-store-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function record(flowId: string, overrides: Partial<FlowRecord> = {}): FlowRecord {
  const now = new Date().toISOString();
  return {
    schema: 1,
    flowId,
    network: "devnet",
    amount: "25000000",
    destination: "0x1111111111111111111111111111111111111111",
    destinationWasEncrypted: true,
    relay: "0x2222222222222222222222222222222222222222",
    freshWallet: "7Kq2aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    destinationDex: 0,
    quote: { maxFee: "237070", netAmount: "24762930", estimatedCredited: "24762930" },
    step: "intent",
    status: "running",
    fundsLocation: "pool",
    signatures: {},
    steps: [],
    error: null,
    createdAt: now,
    updatedAt: now,
    expiresAt: new Date(Date.now() + 900_000).toISOString(),
    ...overrides,
  };
}

describe("writeFileAtomic", () => {
  it("replaces the target and leaves no temp files behind", async () => {
    const path = join(dir, "thing.json");
    await writeFileAtomic(path, "first");
    await writeFileAtomic(path, "second");

    expect(await readFile(path, "utf-8")).toBe("second");
    expect((await readdir(dir)).filter((entry) => entry.endsWith(".tmp"))).toEqual([]);
  });
});

describe("FlowStore persistence", () => {
  it("writes a record to disk before returning from create", async () => {
    const store = await FlowStore.open(dir);
    await store.create(record("f_a"));

    // Read the file directly: the point of the store is that the record exists
    // on disk, not that it exists in a Map.
    const onDisk = JSON.parse(await readFile(join(dir, "f_a.json"), "utf-8")) as FlowRecord;
    expect(onDisk.flowId).toBe("f_a");
    expect(onDisk.amount).toBe("25000000");
  });

  it("never persists a keypair — only the flow id, amount, destination and step", async () => {
    // The fresh wallet is derived from (measurement, flowId), so there is no
    // secret to store and none to lose. If this test ever fails, OQ-6 got worse.
    const store = await FlowStore.open(dir);
    await store.create(record("f_keys"));

    const raw = await readFile(join(dir, "f_keys.json"), "utf-8");
    expect(raw).not.toMatch(/secretKey|privateKey|seed|mnemonic/i);
  });

  it("reloads every record on open", async () => {
    const first = await FlowStore.open(dir);
    await first.create(record("f_a"));
    await first.create(record("f_b", { step: "unshield" }));

    const reopened = await FlowStore.open(dir);
    expect(
      reopened
        .list()
        .map((entry) => entry.flowId)
        .sort(),
    ).toEqual(["f_a", "f_b"]);
    expect(reopened.get("f_b")?.step).toBe("unshield");
  });

  it("skips an unreadable record rather than refusing to start", async () => {
    const first = await FlowStore.open(dir);
    await first.create(record("f_good"));
    await writeFile(join(dir, "f_torn.json"), "{ not json", "utf-8");

    const reopened = await FlowStore.open(dir);
    expect(reopened.list().map((entry) => entry.flowId)).toEqual(["f_good"]);
  });

  it("refuses to create the same flow twice", async () => {
    const store = await FlowStore.open(dir);
    await store.create(record("f_a"));
    await expect(store.create(record("f_a"))).rejects.toThrow(/already exists/);
  });

  it("does not mutate the stored record when the mutator throws", async () => {
    const store = await FlowStore.open(dir);
    await store.create(record("f_a"));

    await expect(
      store.update("f_a", (next) => {
        next.step = "bridge";
        throw new Error("nope");
      }),
    ).rejects.toThrow("nope");

    expect(store.get("f_a")?.step).toBe("intent");
  });
});

describe("FlowStore idempotency", () => {
  it("claims a step once and reports it in progress on the second call", async () => {
    const store = await FlowStore.open(dir);
    await store.create(record("f_a"));

    expect(await store.claimStep("f_a", "bridge")).toEqual({ outcome: "claimed" });
    expect(await store.claimStep("f_a", "bridge")).toEqual({ outcome: "in-progress" });
  });

  it("persists the claim before the step runs", async () => {
    const store = await FlowStore.open(dir);
    await store.create(record("f_a"));
    await store.claimStep("f_a", "bridge");

    const onDisk = JSON.parse(await readFile(join(dir, "f_a.json"), "utf-8")) as FlowRecord;
    expect(onDisk.steps).toEqual([expect.objectContaining({ step: "bridge", phase: "started" })]);
  });

  it("reports a completed step as already-done, with its signature", async () => {
    const store = await FlowStore.open(dir);
    await store.create(record("f_a"));
    await store.claimStep("f_a", "bridge");
    await store.completeStep("f_a", "bridge", {
      signature: "sig-1",
      fundsLocation: "in-flight-cctp",
    });

    expect(await store.claimStep("f_a", "bridge")).toEqual({
      outcome: "already-done",
      signature: "sig-1",
    });
    expect(store.get("f_a")?.signatures.bridge).toBe("sig-1");
    expect(store.get("f_a")?.fundsLocation).toBe("in-flight-cctp");
  });

  it("a second start cannot bridge twice across a restart", async () => {
    // The scenario requirement 7 is about: the bridge succeeded, the process
    // died, something calls start again.
    const first = await FlowStore.open(dir);
    await first.create(record("f_a"));
    await first.claimStep("f_a", "bridge");
    await first.completeStep("f_a", "bridge", { signature: "sig-1" });

    const reopened = await FlowStore.open(dir);
    expect(await reopened.claimStep("f_a", "bridge")).toEqual({
      outcome: "already-done",
      signature: "sig-1",
    });
  });

  it("refuses a money step that a dead process started and never finished", async () => {
    const first = await FlowStore.open(dir);
    await first.create(record("f_a"));
    await first.claimStep("f_a", "bridge");

    // No completeStep: the process vanished mid-burn.
    const reopened = await FlowStore.open(dir);
    const claim = await reopened.claimStep("f_a", "bridge");
    expect(claim.outcome).toBe("in-doubt");
    expect(reopened.inDoubtStep("f_a")?.step).toBe("bridge");
  });

  it("re-runs a read-only step that a dead process left open", async () => {
    // POLL is a balance read. Replaying it costs nothing, so an ambiguous
    // crash must not strand the flow.
    const first = await FlowStore.open(dir);
    await first.create(record("f_a"));
    await first.claimStep("f_a", "poll");

    const reopened = await FlowStore.open(dir);
    expect(await reopened.claimStep("f_a", "poll")).toEqual({ outcome: "claimed" });
    expect(reopened.inDoubtStep("f_a")).toBeUndefined();
  });

  it("allows a retry after an explicit failure", async () => {
    const store = await FlowStore.open(dir);
    await store.create(record("f_a"));
    await store.claimStep("f_a", "unshield");
    await store.failStep("f_a", "unshield", "relay refused", "fresh-private");

    expect(store.get("f_a")?.status).toBe("failed");
    expect(store.get("f_a")?.fundsLocation).toBe("fresh-private");
    expect(await store.claimStep("f_a", "unshield")).toEqual({ outcome: "claimed" });
    expect(store.get("f_a")?.status).toBe("running");
  });

  it("tracks which steps have succeeded, so resume knows where to re-enter", async () => {
    const store = await FlowStore.open(dir);
    await store.create(record("f_a"));

    await store.claimStep("f_a", "unshield");
    await store.completeStep("f_a", "unshield", { signature: "u" });

    expect(store.hasSucceeded("f_a", "unshield")).toBe(true);
    expect(store.hasSucceeded("f_a", "bridge")).toBe(false);
  });

  it("marks the flow done only when asked to", async () => {
    const store = await FlowStore.open(dir);
    await store.create(record("f_a"));
    await store.claimStep("f_a", "forward");
    const done = await store.completeStep("f_a", "forward", { status: "done" });

    expect(done.status).toBe("done");
    expect(done.step).toBe("forward");
  });
});
