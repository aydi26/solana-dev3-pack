/**
 * The copy on the judging surface, guarded.
 *
 * Two kinds of defect have already shipped to this bundle and both are the kind
 * a reviewer reads past:
 *
 *   1. A claim `docs/02-privacy-model.md` §7 forbids outright. "self-custody"
 *      reached `ResourcesPage.jsx` and sat there — the orchestrator holds the
 *      funds between steps 3 and 7, so the word is false as well as banned.
 *   2. A caveat the code outgrew. The diff used to warn that the user's
 *      HyperCore destination travelled in `hookData`. It does not: `intent.ts`
 *      and `engine.ts` both put the **relay** there. An over-warning is still a
 *      wrong statement about the system, and it is the half that drifted.
 *
 * Neither is catchable by a type. So the strings themselves are asserted, and
 * the whole of `apps/web/src` is scanned for the banned word, because the next
 * place it appears will not be the place it appeared last time.
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DIFF_CAVEATS,
  DIFF_CONCLUSION,
  FILLER_STEPS,
  STEPS,
  buildDiffRows,
  diffCopyFor,
  stepStatuses,
  stepsFor,
  type LiveFlow,
} from "./pipeline.js";

const WEB_SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Every source and copy file in the browser bundle, as text. */
function webSourceFiles(dir: string = WEB_SRC): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      // Fonts are binary and `css/` is vendored. Neither carries claims.
      if (entry.name === "fonts" || entry.name === "assets") continue;
      out.push(...webSourceFiles(path));
    } else if (/\.(ts|tsx|jsx|css|html)$/.test(entry.name)) {
      out.push({ path, text: readFileSync(path, "utf8") });
    }
  }
  return out;
}

describe("forbidden claims", () => {
  it("never describes Lethe as self-custodial anywhere in the bundle", () => {
    // docs/02-privacy-model.md:140 — "Nothing in this repo may describe Lethe as
    // self-custodial". docs/05-glossary.md anti-glossaries it. There is no
    // qualified use of the word that belongs in a UI string, so this is a flat
    // ban rather than an attempt to parse negation.
    const offenders = webSourceFiles()
      .filter(({ path }) => !path.endsWith("pipeline.test.ts"))
      .filter(({ text }) => /self[-\s]?custod/i.test(text))
      .map(({ path }) => path);

    expect(offenders).toEqual([]);
  });
});

describe("DIFF_CAVEATS", () => {
  it("does not claim the user's destination is on the Solana record", () => {
    // It is not, and has not been since the hook started naming the relay. The
    // relay rows in `buildDiffRows` are the current half; this caveat was the
    // stale one.
    const text = DIFF_CAVEATS.join(" ");
    expect(text).not.toMatch(/your .{0,30}destination is carried in the CCTP hook/i);
    expect(text).not.toMatch(/destination[^.]{0,60}public on Solana/i);
  });

  it("still says what Hyperliquid can see, because that part is true", () => {
    expect(DIFF_CAVEATS.join(" ")).toMatch(/Hyperliquid sees/i);
  });

  it("keeps the caveats that are not negotiable", () => {
    const text = DIFF_CAVEATS.join(" ");
    // Public deposit, public amounts, timing correlation, and us in the trust
    // boundary. Removing any of these turns the diff into an overclaim.
    expect(text).toMatch(/deposit into the pool is public/i);
    expect(text).toMatch(/amounts are public/i);
    expect(text).toMatch(/correlate/i);
    expect(text).toMatch(/orchestrator is told your destination/i);
  });
});

describe("buildDiffRows", () => {
  it("names the relay in the burn, never the user", () => {
    const bridge = buildDiffRows(null).find((row) => row.step === "bridge");
    expect(bridge?.reality.text).toMatch(/relay/i);
  });

  it("hides exactly the steps that have no on-chain counterpart", () => {
    // INTENT and REDISTRIBUTE are the hop. They are the product, and they are
    // the two rows an observer has nothing for.
    const hidden = buildDiffRows(null)
      .filter((row) => row.observer === null)
      .map((row) => row.step);
    expect(hidden).toEqual(["intent", "redistribute"]);
  });

  it("covers every pipeline step exactly once, in order", () => {
    expect(buildDiffRows(null).map((row) => row.step)).toEqual(STEPS.map((step) => step.key));
  });

  it("renders without numbers before an amount is typed", () => {
    for (const row of buildDiffRows(null)) {
      expect(row.observer?.amount).toBeUndefined();
      expect(row.reality.amount).toBeUndefined();
    }
  });
});

describe("STEPS", () => {
  it("makes the user sign exactly twice — DEPOSIT and REDISTRIBUTE", () => {
    // CONTEXT.md: a third user signature means the old four-leg design has crept
    // back in. The UI is where that would first be visible.
    const signed = STEPS.filter((step) => step.actor === "you").map((step) => step.label);
    expect(signed).toEqual(["DEPOSIT", "REDISTRIBUTE"]);
  });

  it("numbers the steps 1 to 7 in the repo's vocabulary", () => {
    expect(STEPS.map((step) => step.index)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(STEPS.map((step) => step.label)).toEqual([
      "DEPOSIT",
      "INTENT",
      "REDISTRIBUTE",
      "UNSHIELD",
      "BRIDGE",
      "POLL",
      "FORWARD",
    ]);
  });
});

describe("stepStatuses", () => {
  const flow = (over: Partial<LiveFlow> = {}): LiveFlow => ({
    step: "intent",
    status: "running",
    signatures: {},
    ...over,
  });

  it("lights the signature the user still owes while the record sits at INTENT", () => {
    // The flow record stays at `step: "intent"` for the whole time the browser
    // is collecting signatures, so this is the only window where the UI knows
    // more than the orchestrator does.
    const fresh = stepStatuses(flow());
    expect(fresh.intent).toBe("completed");
    expect(fresh.deposit).toBe("active");
    expect(fresh.redistribute).toBe("pending");

    const deposited = stepStatuses(flow({ signatures: { deposit: "sig1" } }));
    expect(deposited.deposit).toBe("completed");
    expect(deposited.redistribute).toBe("active");
  });

  it("does not read step 1 as done just because INTENT comes second in the list", () => {
    // The display order is DEPOSIT, INTENT, REDISTRIBUTE and the execution
    // order is INTENT, DEPOSIT, REDISTRIBUTE. A positional comparison against
    // `step` would mark DEPOSIT completed before the user had signed anything.
    expect(stepStatuses(flow()).deposit).not.toBe("completed");
  });

  it("never shows a user step as pending once the engine is driving", () => {
    // `engine.start` runs after step 3 is submitted and
    // `requireSignableFlow` refuses to build either transaction past it, so
    // both are behind anything the engine reports.
    const statuses = stepStatuses(flow({ step: "bridge", signatures: {} }));
    expect(statuses.deposit).toBe("completed");
    expect(statuses.redistribute).toBe("completed");
    expect(statuses.unshield).toBe("completed");
    expect(statuses.bridge).toBe("active");
    expect(statuses.poll).toBe("pending");
    expect(statuses.forward).toBe("pending");
  });

  it("treats PREFLIGHT as INTENT, because it has no row of its own", () => {
    expect(stepStatuses(flow({ step: "preflight" })).intent).toBe("completed");
  });

  it("reads a finished flow as finished rather than as still running step 7", () => {
    // `step: "forward", status: "done"` is the completion signal —
    // `fundsLocation` has no terminal value. See `toStatusBody`.
    const statuses = stepStatuses(
      flow({ step: "forward", status: "done", signatures: { deposit: "a", redistribute: "b" } }),
    );
    expect(Object.values(statuses).every((status) => status === "completed")).toBe(true);
  });

  it("marks the step that failed as failed and leaves the rest alone", () => {
    const statuses = stepStatuses(flow({ step: "unshield", status: "failed" }));
    expect(statuses.unshield).toBe("failed");
    expect(statuses.bridge).toBe("pending");
    expect(statuses.redistribute).toBe("completed");
  });

  it("fails the step the browser stopped on, not the step the record is at", () => {
    // A declined or expired signature is about step 1 or step 3; the record
    // still says `intent`. `useFlowRun` synthesises the step, and nothing
    // else in the system reports `deposit` or `redistribute` as current.
    const statuses = stepStatuses(flow({ step: "redistribute", status: "failed" }));
    expect(statuses.redistribute).toBe("failed");
    expect(statuses.unshield).toBe("pending");
  });

  it("covers every row, so no step renders without a status", () => {
    const statuses = stepStatuses(flow({ step: "poll" }));
    for (const step of STEPS) expect(statuses[step.key]).toBeDefined();
  });
});

describe("DIFF_CONCLUSION", () => {
  it("claims the removed link and nothing stronger", () => {
    const text = `${DIFF_CONCLUSION.observer} ${DIFF_CONCLUSION.reality}`;
    expect(text).not.toMatch(/anonymous|untraceable|zero[-\s]?knowledge|trustless/i);
  });
});

describe("filler route copy", () => {
  it("keeps the orchestrator's seven step keys, in the same order", () => {
    // The engine reports `unshield`, `bridge`, `poll`, `forward` on both routes;
    // only what each slot means changes. A key out of place lights the wrong row.
    expect(FILLER_STEPS.map((step) => step.key)).toEqual(STEPS.map((step) => step.key));
    expect(FILLER_STEPS.map((step) => step.index)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(stepsFor("filler")).toBe(FILLER_STEPS);
    expect(stepsFor("cctp")).toBe(STEPS);
  });

  it("does not mention Circle or a burn, which this route never does", () => {
    const text = [
      ...FILLER_STEPS.map((step) => step.detail),
      ...buildDiffRows(null, "filler").flatMap((row) => [
        row.observer?.text ?? "",
        row.reality.text,
      ]),
    ].join(" ");
    expect(text).not.toMatch(/CCTP|Circle|burn/i);
  });

  it("covers every step once and hides only what has no public counterpart", () => {
    const rows = buildDiffRows(null, "filler");
    expect(rows.map((row) => row.step)).toEqual(FILLER_STEPS.map((step) => step.key));
    expect(rows.filter((row) => row.observer === null).map((row) => row.step)).toEqual([
      "intent",
      "redistribute",
      "poll",
    ]);
  });

  it("keeps the non-negotiable caveats, the filler's view included", () => {
    const { conclusion, caveats } = diffCopyFor("filler");
    const text = caveats.join(" ");
    expect(text).toMatch(/is public/i);
    expect(text).toMatch(/amounts are public/i);
    expect(text).toMatch(/correlate/i);
    expect(text).toMatch(/orchestrator is told your destination/i);
    expect(text).toMatch(/filler sees both sides/i);
    expect(`${conclusion.observer} ${conclusion.reality}`).not.toMatch(
      /anonymous|untraceable|zero[-\s]?knowledge|trustless/i,
    );
  });

  it("leaves the CCTP copy as it was", () => {
    expect(diffCopyFor("cctp")).toEqual({ conclusion: DIFF_CONCLUSION, caveats: DIFF_CAVEATS });
    expect(buildDiffRows(null)).toEqual(buildDiffRows(null, "cctp"));
  });
});

describe("filler route with direct delivery", () => {
  it("drops SETTLE and renumbers the remaining six steps", async () => {
    const { stepsFor } = await import("./pipeline.js");
    const steps = stepsFor("filler", true);
    expect(steps.map((step) => step.label)).toEqual([
      "DEPOSIT",
      "INTENT",
      "REDISTRIBUTE",
      "DELIVER",
      "INVENTORY",
      "FORWARD",
    ]);
    expect(steps.map((step) => step.index)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(steps.some((step) => step.detail.includes("fresh wallet"))).toBe(false);
  });

  it("shows the observer no fresh wallet and no settlement", async () => {
    const { buildDiffRows } = await import("./pipeline.js");
    const rows = buildDiffRows(null, "filler", true);
    expect(rows.some((row) => row.step === "bridge")).toBe(false);
    expect(JSON.stringify(rows)).not.toMatch(/fresh wallet/);
  });
});
